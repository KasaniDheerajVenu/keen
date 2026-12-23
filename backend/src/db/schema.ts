import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, numeric, pgPolicy, pgSchema, primaryKey,
  smallint, text, timestamp, unique, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { accessLevels, decisions, priorities, roles, tenantStatuses, ticketStatuses, verificationStatuses,
  type AssistantScope, type Settings } from '../types/enterprise.js';
import type { ReasonCode } from '../types/common.js';
import type { NodeTraceEntry } from '../types/graph.js';
import type { ClauseOutcome, EvaluationData, EvaluationResponse, Judgment } from '../types/pipeline.js';

export const keen = pgSchema('keen');
export const accountStatus = keen.enum('account_status', ['INVITED', 'ACTIVE', 'DISABLED']);
export const answerScope = keen.enum('answer_scope', ['GENERAL', 'CONTEXTUAL', 'PERSONAL', 'UNKNOWN']);
export const decision = keen.enum('decision', decisions);
export const departmentAccess = keen.enum('department_access', accessLevels);
export const interactionStatus = keen.enum('interaction_status', ['PENDING', 'RETRY_PENDING', 'RESOLVED', 'ESCALATED']);
export const jobStatus = keen.enum('job_status', ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']);
export const membershipRole = keen.enum('membership_role', roles);
export const priority = keen.enum('priority', priorities);
export const processingStatus = keen.enum('processing_status', ['PENDING', 'COMPLETED', 'FAILED']);
export const tenantStatus = keen.enum('tenant_status', tenantStatuses);
export const ticketEventType = keen.enum('ticket_event_type', ['CREATED', 'ASSIGNED', 'REASSIGNED', 'NOTE_ADDED', 'STATUS_CHANGED', 'RESOLVED', 'CLOSED', 'REOPENED']);
export const ticketStatus = keen.enum('ticket_status', ticketStatuses);
export const verification = keen.enum('verification', verificationStatuses);

const instant = (name: string) => timestamp(name, { withTimezone: true });
const tenantMatch = sql`(tenant_id = keen.tenant_context())`;
const tenantPolicy = () => pgPolicy('tenant_scope', { to: ['keen_app', 'keen_worker'],
  using: tenantMatch, withCheck: tenantMatch });

export const tenants = keen.table('tenants', {
  id: uuid().defaultRandom().primaryKey(),
  name: varchar({ length: 150 }).notNull(),
  slug: varchar({ length: 100 }).notNull(),
  status: tenantStatus().default('INACTIVE').notNull(),
  settings: jsonb().$type<Partial<Settings>>().default({}).notNull(),
  configVersion: integer('config_version').default(1).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, table => [
  check('tenants_config_version_check', sql`(config_version > 0)`),
  unique('tenants_slug_key').on(table.slug),
  pgPolicy('lookup_tenants', { to: 'keen_lookup', using: sql`true` }),
  pgPolicy('platform_tenants', { to: 'keen_app', using: sql`keen.is_platform_actor()`, withCheck: sql`keen.is_platform_actor()` }),
  pgPolicy('tenant_creation_guard', { as: 'restrictive', for: 'insert', to: 'keen_app', withCheck: sql`keen.is_platform_actor()` }),
  pgPolicy('tenant_scope', { to: ['keen_app', 'keen_worker'], using: sql`(id = keen.tenant_context())` }),
]).enableRLS();

export const departments = keen.table('departments', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: varchar({ length: 50 }).notNull(),
  name: varchar({ length: 100 }).notNull(),
  description: varchar({ length: 1500 }).default('').notNull(),
  isDefault: boolean('is_default').default(false).notNull(),
  isSafetyDestination: boolean('is_safety_destination').default(false).notNull(),
  isSensitive: boolean('is_sensitive').default(false).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, table => [
  uniqueIndex('one_default_department').on(table.tenantId).where(sql`is_default`),
  uniqueIndex('one_safety_department').on(table.tenantId).where(sql`is_safety_destination`),
  check('departments_check', sql`((NOT is_safety_destination) OR is_sensitive)`),
  check('departments_check1', sql`(is_active OR (NOT (is_default OR is_safety_destination)))`),
  foreignKey({ name: 'departments_tenant_id_fkey',
    columns: [table.tenantId], foreignColumns: [tenants.id] }),
  unique('departments_tenant_id_code_key').on(table.tenantId, table.code),
  unique('departments_tenant_id_id_key').on(table.tenantId, table.id),
  tenantPolicy(),
]).enableRLS();

export const adminUsers = keen.table('admin_users', {
  id: uuid().defaultRandom().primaryKey(),
  email: varchar({ length: 255 }).notNull(),
  fullName: varchar('full_name', { length: 150 }).notNull(),
  passwordHash: text('password_hash'),
  isPlatformAdmin: boolean('is_platform_admin').default(false).notNull(),
  status: accountStatus().default('INVITED').notNull(),
  activationHash: text('activation_hash'),
  activationExpiresAt: instant('activation_expires_at'),
  emailVerifiedAt: instant('email_verified_at'),
  lastLoginAt: instant('last_login_at'),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, table => [
  check('admin_users_check', sql`((status <> 'ACTIVE'::keen.account_status) OR (password_hash IS NOT NULL))`),
  check('admin_users_email_check', sql`((email)::text = lower((email)::text))`),
  unique('admin_users_activation_hash_key').on(table.activationHash),
  unique('admin_users_email_key').on(table.email),
  pgPolicy('identity_scope', { to: 'keen_app', using: sql`((id = (NULLIF(current_setting('keen.admin_id'::text, true), ''::text))::uuid) OR (EXISTS ( SELECT 1
   FROM keen.admin_memberships m
  WHERE (m.admin_user_id = admin_users.id))))` }),
  pgPolicy('lookup_users', { to: 'keen_lookup', using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const adminMemberships = keen.table('admin_memberships', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  adminUserId: uuid('admin_user_id').notNull(),
  role: membershipRole().notNull(),
  status: text().$type<'ACTIVE' | 'REVOKED'>().default('ACTIVE').notNull(),
  createdByAdminId: uuid('created_by_admin_id'),
  version: integer().default(1).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, table => [
  index('memberships_user').on(table.adminUserId),
  check('admin_memberships_status_check', sql`(status = ANY (ARRAY['ACTIVE'::text, 'REVOKED'::text]))`),
  check('admin_memberships_version_check', sql`(version > 0)`),
  foreignKey({ name: 'admin_memberships_admin_user_id_fkey',
    columns: [table.adminUserId], foreignColumns: [adminUsers.id] }),
  foreignKey({ name: 'admin_memberships_created_by_admin_id_fkey',
    columns: [table.createdByAdminId], foreignColumns: [adminUsers.id] }),
  foreignKey({ name: 'admin_memberships_tenant_id_fkey',
    columns: [table.tenantId], foreignColumns: [tenants.id] }),
  unique('admin_memberships_tenant_id_admin_user_id_key').on(table.tenantId, table.adminUserId),
  unique('admin_memberships_tenant_id_id_admin_user_id_key').on(table.tenantId, table.id, table.adminUserId),
  unique('admin_memberships_tenant_id_id_key').on(table.tenantId, table.id),
  pgPolicy('lookup_memberships', { to: 'keen_lookup', using: sql`true` }),
  tenantPolicy(),
]).enableRLS();

export const departmentGrants = keen.table('department_grants', {
  tenantId: uuid('tenant_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  departmentId: uuid('department_id').notNull(),
  accessLevel: departmentAccess('access_level').notNull(),
  createdByAdminId: uuid('created_by_admin_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, table => [
  foreignKey({ name: 'department_grants_created_by_admin_id_fkey',
    columns: [table.createdByAdminId], foreignColumns: [adminUsers.id] }),
  foreignKey({ name: 'department_grants_tenant_id_department_id_fkey',
    columns: [table.tenantId, table.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'department_grants_tenant_id_membership_id_fkey',
    columns: [table.tenantId, table.membershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  primaryKey({ name: 'department_grants_pkey', columns: [table.tenantId, table.membershipId, table.departmentId] }),
  tenantPolicy(),
  pgPolicy('staff_invitation_department_scope', { for: 'select', to: 'keen_lookup',
    using: sql`tenant_id = keen.tenant_context()` }),
]).enableRLS();

export const adminSessions = keen.table('admin_sessions', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id'),
  adminUserId: uuid('admin_user_id').notNull(),
  membershipId: uuid('membership_id'),
  refreshTokenHash: text('refresh_token_hash').notNull(),
  expiresAt: instant('expires_at').notNull(),
  revokedAt: instant('revoked_at'),
  lastUsedAt: instant('last_used_at'),
  createdAt: instant('created_at').defaultNow().notNull(),
}, table => [
  index('sessions_user').on(table.adminUserId),
  check('admin_sessions_check', sql`((tenant_id IS NULL) = (membership_id IS NULL))`),
  foreignKey({ name: 'admin_sessions_admin_user_id_fkey',
    columns: [table.adminUserId], foreignColumns: [adminUsers.id] }),
  foreignKey({ name: 'admin_sessions_tenant_id_fkey',
    columns: [table.tenantId], foreignColumns: [tenants.id] }),
  foreignKey({ name: 'admin_sessions_tenant_id_membership_id_admin_user_id_fkey',
    columns: [table.tenantId, table.membershipId, table.adminUserId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id, adminMemberships.adminUserId] }),
  unique('admin_sessions_refresh_token_hash_key').on(table.refreshTokenHash),
  pgPolicy('lookup_sessions', { to: 'keen_lookup', using: sql`true` }),
  pgPolicy('session_scope', { to: 'keen_app', using: sql`(admin_user_id = (NULLIF(current_setting('keen.admin_id'::text, true), ''::text))::uuid)`, withCheck: sql`(admin_user_id = (NULLIF(current_setting('keen.admin_id'::text, true), ''::text))::uuid)` }),
]).enableRLS();

export const assistants = keen.table('assistants', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: varchar({ length: 100 }).notNull(),
  name: varchar({ length: 150 }).notNull(),
  description: varchar({ length: 1500 }).default('').notNull(),
  status: text().$type<'ACTIVE' | 'DISABLED'>().default('ACTIVE').notNull(),
  createdByMembershipId: uuid('created_by_membership_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
}, table => [
  check('assistants_status_check', sql`(status = ANY (ARRAY['ACTIVE'::text, 'DISABLED'::text]))`),
  foreignKey({ name: 'assistants_tenant_id_created_by_membership_id_fkey',
    columns: [table.tenantId, table.createdByMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  foreignKey({ name: 'assistants_tenant_id_fkey',
    columns: [table.tenantId], foreignColumns: [tenants.id] }),
  unique('assistants_tenant_id_code_key').on(table.tenantId, table.code),
  unique('assistants_tenant_id_id_key').on(table.tenantId, table.id),
  pgPolicy('lookup_assistants', { to: 'keen_lookup', using: sql`true` }),
  tenantPolicy(),
]).enableRLS();

export const assistantCredentials = keen.table('assistant_credentials', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assistantId: uuid('assistant_id').notNull(),
  keyPrefix: varchar('key_prefix', { length: 50 }).notNull(),
  secretHash: text('secret_hash').notNull(),
  scopes: text().array().$type<AssistantScope[]>().notNull(),
  status: text().$type<'ACTIVE' | 'REVOKED'>().default('ACTIVE').notNull(),
  expiresAt: instant('expires_at').notNull(),
  lastUsedAt: instant('last_used_at'),
  createdByMembershipId: uuid('created_by_membership_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
  revokedAt: instant('revoked_at'),
}, table => [
  check('assistant_credentials_scopes_check', sql`((cardinality(scopes) > 0) AND (scopes <@ ARRAY['evaluation:create'::text, 'evaluation:read'::text]))`),
  check('assistant_credentials_status_check', sql`(status = ANY (ARRAY['ACTIVE'::text, 'REVOKED'::text]))`),
  foreignKey({ name: 'assistant_credentials_tenant_id_assistant_id_fkey',
    columns: [table.tenantId, table.assistantId], foreignColumns: [assistants.tenantId, assistants.id] }),
  foreignKey({ name: 'assistant_credentials_tenant_id_created_by_membership_id_fkey',
    columns: [table.tenantId, table.createdByMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  unique('assistant_credentials_key_prefix_key').on(table.keyPrefix),
  unique('assistant_credentials_tenant_id_assistant_id_id_key').on(table.tenantId, table.assistantId, table.id),
  unique('assistant_credentials_tenant_id_id_key').on(table.tenantId, table.id),
  pgPolicy('lookup_credentials', { to: 'keen_lookup', using: sql`true` }),
  tenantPolicy(),
]).enableRLS();

export const conversationSessions = keen.table('conversation_sessions', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assistantId: uuid('assistant_id').notNull(),
  externalSessionId: varchar('external_session_id', { length: 255 }).notNull(),
  externalUserScope: varchar('external_user_scope', { length: 255 }).default('').notNull(),
  orderedByClient: boolean('ordered_by_client'),
  lastTurnSequence: integer('last_turn_sequence').default(0).notNull(),
  historyVersion: integer('history_version').default(0).notNull(),
  externalRequesterId: varchar('external_requester_id', { length: 255 }),
  createdAt: instant('created_at').defaultNow().notNull(),
  lastActivityAt: instant('last_activity_at').defaultNow().notNull(),
}, table => [
  foreignKey({ name: 'conversation_sessions_tenant_id_assistant_id_fkey',
    columns: [table.tenantId, table.assistantId], foreignColumns: [assistants.tenantId, assistants.id] }),
  unique('conversation_sessions_external_identity').on(table.tenantId, table.assistantId, table.externalSessionId, table.externalUserScope),
  unique('conversation_sessions_tenant_id_assistant_id_id_key').on(table.tenantId, table.assistantId, table.id),
  unique('conversation_sessions_tenant_id_id_key').on(table.tenantId, table.id),
  tenantPolicy(),
]).enableRLS();

export const interactions = keen.table('interactions', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assistantId: uuid('assistant_id').notNull(),
  sessionId: uuid('session_id').notNull(),
  turnSequence: integer('turn_sequence'),
  deliveryStatus: text('delivery_status').$type<'ASSUMED' | 'CONFIRMED'>(),
  deliveredAnswer: text('delivered_answer'),
  question: text().notNull(),
  questionHash: varchar('question_hash', { length: 64 }),
  originalQuestionHash: varchar('original_question_hash', { length: 64 }),
  agentId: varchar('agent_id', { length: 128 }),
  externalTraceId: varchar('external_trace_id', { length: 128 }),
  externalRequesterId: varchar('external_requester_id', { length: 255 }),
  status: interactionStatus().default('PENDING').notNull(),
  retryCount: integer('retry_count').default(0).notNull(),
  maxRetries: integer('max_retries').notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
  contentPurgedAt: instant('content_purged_at'),
}, table => [
  index('interactions_session').on(table.tenantId, table.sessionId, table.createdAt),
  uniqueIndex('interactions_turn').on(table.tenantId, table.assistantId, table.sessionId, table.turnSequence.desc())
    .where(sql`turn_sequence IS NOT NULL`),
  index('interactions_visible_turn').on(table.tenantId, table.assistantId, table.sessionId, table.turnSequence.desc())
    .where(sql`turn_sequence IS NOT NULL AND delivery_status IS NOT NULL AND content_purged_at IS NULL`),
  check('interactions_turn_sequence_check', sql`turn_sequence > 0`),
  check('interactions_delivery_status_check', sql`delivery_status IN ('ASSUMED','CONFIRMED')`),
  index('interactions_question').on(table.tenantId, table.questionHash, table.createdAt),
  index('interactions_retention').on(table.tenantId, table.updatedAt).where(sql`content_purged_at IS NULL AND status IN ('RESOLVED','ESCALATED')`),
  check('interactions_max_retries_check', sql`((max_retries >= 0) AND (max_retries <= 5))`),
  check('interactions_retry_count_check', sql`(retry_count >= 0)`),
  foreignKey({ name: 'interactions_tenant_id_assistant_id_session_id_fkey',
    columns: [table.tenantId, table.assistantId, table.sessionId], foreignColumns: [conversationSessions.tenantId, conversationSessions.assistantId, conversationSessions.id] }),
  unique('interactions_tenant_id_assistant_id_id_key').on(table.tenantId, table.assistantId, table.id),
  unique('interactions_tenant_id_id_key').on(table.tenantId, table.id),
  tenantPolicy(),
]).enableRLS();

export const evaluations = keen.table('evaluations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assistantId: uuid('assistant_id').notNull(),
  interactionId: uuid('interaction_id').notNull(),
  credentialId: uuid('credential_id').notNull(),
  requestId: varchar('request_id', { length: 255 }).notNull(),
  requestFingerprint: varchar('request_fingerprint', { length: 64 }).notNull(),
  attemptNumber: integer('attempt_number').notNull(),
  answer: text().notNull(),
  conversationHistory: jsonb('conversation_history').$type<NonNullable<EvaluationData['conversationHistory']>>().default([]).notNull(),
  conversationSummary: text('conversation_summary'),
  sourceEvidence: jsonb('source_evidence').$type<NonNullable<EvaluationData['sourceContext']>>().default([]).notNull(),
  processingStatus: processingStatus('processing_status').default('PENDING').notNull(),
  leaseUntil: instant('lease_until').notNull(),
  leaseToken: uuid('lease_token').notNull(),
  intent: varchar({ length: 100 }),
  scope: answerScope(),
  departmentId: uuid('department_id'),
  decision: decision(),
  priority: priority(),
  reasonCodes: jsonb('reason_codes').$type<ReasonCode[]>(),
  reasonMessage: text('reason_message'),
  contractClauses: jsonb('contract_clauses').$type<ClauseOutcome[]>(),
  modelProbabilities: jsonb('model_probabilities').$type<Judgment>(),
  factualVerification: verification('factual_verification'),
  completedLayer: smallint('completed_layer'),
  evaluatorVersion: varchar('evaluator_version', { length: 100 }).notNull(),
  policyVersion: integer('policy_version').notNull(),
  policySnapshot: jsonb('policy_snapshot').$type<Settings>().notNull(),
  retryInstruction: text('retry_instruction'),
  reframedQuestion: text('reframed_question'),
  latencyMs: integer('latency_ms'),
  nodeTrace: jsonb('node_trace').$type<NodeTraceEntry[]>(),
  inputTokens: integer('input_tokens'),
  admission: jsonb().$type<{
    guardrails: NonNullable<import('../types/pipeline.js').EvaluationWork['guardrails']>;
    externalTelemetry?: EvaluationData['externalTelemetry'];
  }>(),
  estimatedInputCostUsd: numeric('estimated_input_cost_usd', { precision: 24, scale: 12 }),
  estimatedOutputCostUsd: numeric('estimated_output_cost_usd', { precision: 24, scale: 12 }),
  estimatedTotalCostUsd: numeric('estimated_total_cost_usd', { precision: 24, scale: 12 }),
  response: jsonb().$type<EvaluationResponse>(),
  conversationTone: varchar('conversation_tone', { length: 16 }),
  routingSource: varchar('routing_source', { length: 40 }),
  createdAt: instant('created_at').defaultNow().notNull(),
  completedAt: instant('completed_at'),
}, table => [
  index('evaluations_recent').on(table.tenantId, table.createdAt.desc().nullsFirst()),
  index('evaluations_recovery').on(table.tenantId, table.leaseUntil).where(sql`processing_status = 'PENDING'`),
  index('evaluations_quota').on(table.tenantId, table.leaseUntil, table.createdAt),
  check('evaluations_attempt_number_check', sql`(attempt_number >= 0)`),
  check('evaluations_check', sql`((processing_status = 'COMPLETED'::keen.processing_status) = (decision IS NOT NULL))`),
  check('evaluations_check1', sql`((processing_status <> 'COMPLETED'::keen.processing_status) OR ((priority IS NOT NULL) AND (reason_codes IS NOT NULL) AND (reason_message IS NOT NULL) AND (completed_at IS NOT NULL) AND (completed_layer IS NOT NULL) AND (response IS NOT NULL)))`),
  check('evaluations_completed_layer_check', sql`(completed_layer = 6)`),
  check('evaluations_input_tokens_check', sql`(input_tokens >= 0)`),
  check('evaluations_latency_ms_check', sql`(latency_ms >= 0)`),
  check('evaluations_retry_reframed_question', sql`
    (decision IS DISTINCT FROM 'RETRY' AND reframed_question IS NULL)
    OR (decision IS NOT DISTINCT FROM 'RETRY' AND (
      (reframed_question IS NOT NULL AND length(btrim(reframed_question)) > 0
        AND (response->>'reframedQuestion') IS NOT DISTINCT FROM reframed_question)
      OR (reframed_question IS NULL AND (response->>'contentExpired') IS NOT DISTINCT FROM 'true')
    ))`),
  foreignKey({ name: 'evaluations_tenant_id_assistant_id_credential_id_fkey',
    columns: [table.tenantId, table.assistantId, table.credentialId], foreignColumns: [assistantCredentials.tenantId, assistantCredentials.assistantId, assistantCredentials.id] }),
  foreignKey({ name: 'evaluations_tenant_id_assistant_id_interaction_id_fkey',
    columns: [table.tenantId, table.assistantId, table.interactionId], foreignColumns: [interactions.tenantId, interactions.assistantId, interactions.id] }),
  foreignKey({ name: 'evaluations_tenant_id_department_id_fkey',
    columns: [table.tenantId, table.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  unique('evaluations_tenant_id_assistant_id_request_id_key').on(table.tenantId, table.assistantId, table.requestId),
  unique('evaluations_tenant_id_id_key').on(table.tenantId, table.id),
  unique('evaluations_tenant_id_interaction_id_attempt_number_key').on(table.tenantId, table.interactionId, table.attemptNumber),
  unique('evaluations_tenant_id_interaction_id_id_decision_key').on(table.tenantId, table.interactionId, table.id, table.decision),
  pgPolicy('lookup_aggregate', { for: 'select', to: 'keen_lookup', using: sql`true` }),
  tenantPolicy(),
]).enableRLS();

export const tickets = keen.table('tickets', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ticketNumber: varchar('ticket_number', { length: 50 }).notNull(),
  interactionId: uuid('interaction_id').notNull(),
  evaluationId: uuid('evaluation_id').notNull(),
  triggeringDecision: decision('triggering_decision').default('ESCALATE').notNull(),
  departmentId: uuid('department_id').notNull(),
  assignedToMembershipId: uuid('assigned_to_membership_id'),
  title: varchar({ length: 255 }).notNull(),
  priority: priority().notNull(),
  status: ticketStatus().default('OPEN').notNull(),
  createdByType: text('created_by_type').$type<'SYSTEM'>().default('SYSTEM').notNull(),
  version: integer().default(1).notNull(),
  resolutionSummary: text('resolution_summary'),
  resolvedByMembershipId: uuid('resolved_by_membership_id'),
  closedByMembershipId: uuid('closed_by_membership_id'),
  createdAt: instant('created_at').defaultNow().notNull(),
  updatedAt: instant('updated_at').defaultNow().notNull(),
  resolvedAt: instant('resolved_at'),
  closedAt: instant('closed_at'),
}, table => [
  index('tickets_worklist').on(table.tenantId, table.departmentId, table.status, table.createdAt.desc().nullsFirst()),
  index('tickets_assignee').on(table.tenantId, table.assignedToMembershipId, table.status),
  check('tickets_check', sql`((status <> ALL (ARRAY['RESOLVED'::keen.ticket_status, 'CLOSED'::keen.ticket_status])) OR ((resolved_at IS NOT NULL) AND (resolved_by_membership_id IS NOT NULL) AND (NULLIF(btrim(resolution_summary), ''::text) IS NOT NULL)))`),
  check('tickets_check1', sql`((status <> 'CLOSED'::keen.ticket_status) OR ((closed_at IS NOT NULL) AND (closed_by_membership_id IS NOT NULL)))`),
  check('tickets_created_by_type_check', sql`(created_by_type = 'SYSTEM'::text)`),
  check('tickets_triggering_decision_check', sql`(triggering_decision = 'ESCALATE'::keen.decision)`),
  check('tickets_version_check', sql`(version >= 1)`),
  foreignKey({ name: 'tickets_tenant_id_assigned_to_membership_id_fkey',
    columns: [table.tenantId, table.assignedToMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  foreignKey({ name: 'tickets_tenant_id_closed_by_membership_id_fkey',
    columns: [table.tenantId, table.closedByMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  foreignKey({ name: 'tickets_tenant_id_department_id_fkey',
    columns: [table.tenantId, table.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'tickets_tenant_id_interaction_id_evaluation_id_triggering__fkey',
    columns: [table.tenantId, table.interactionId, table.evaluationId, table.triggeringDecision], foreignColumns: [evaluations.tenantId, evaluations.interactionId, evaluations.id, evaluations.decision] }),
  foreignKey({ name: 'tickets_tenant_id_resolved_by_membership_id_fkey',
    columns: [table.tenantId, table.resolvedByMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  unique('tickets_tenant_id_id_key').on(table.tenantId, table.id),
  unique('tickets_tenant_id_interaction_id_key').on(table.tenantId, table.interactionId),
  unique('tickets_tenant_id_ticket_number_key').on(table.tenantId, table.ticketNumber),
  pgPolicy('tickets_internal_insert', { as: 'restrictive', for: 'insert', to: ['keen_app', 'keen_worker'],
    withCheck: sql`nullif(current_setting('keen.admin_id', true), '') IS NULL` }),
  tenantPolicy(),
]).enableRLS();

export const ticketEvents = keen.table('ticket_events', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ticketId: uuid('ticket_id').notNull(),
  actorType: text('actor_type').$type<'SYSTEM' | 'ADMIN'>().notNull(),
  actorMembershipId: uuid('actor_membership_id'),
  eventType: ticketEventType('event_type').notNull(),
  note: text(),
  previousValues: jsonb('previous_values').$type<Record<string, unknown>>().default({}).notNull(),
  newValues: jsonb('new_values').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
}, table => [
  index('ticket_events_history').on(table.tenantId, table.ticketId, table.createdAt, table.id),
  uniqueIndex('ticket_created_once').on(table.tenantId, table.ticketId).where(sql`event_type = 'CREATED'`),
  check('ticket_events_actor_type_check', sql`(actor_type = ANY (ARRAY['SYSTEM'::text, 'ADMIN'::text]))`),
  check('ticket_events_check', sql`((actor_type = 'ADMIN'::text) = (actor_membership_id IS NOT NULL))`),
  check('ticket_events_check1', sql`((event_type <> ALL (ARRAY['RESOLVED'::keen.ticket_event_type, 'REOPENED'::keen.ticket_event_type, 'NOTE_ADDED'::keen.ticket_event_type])) OR (NULLIF(btrim(note), ''::text) IS NOT NULL))`),
  foreignKey({ name: 'ticket_events_tenant_id_actor_membership_id_fkey',
    columns: [table.tenantId, table.actorMembershipId], foreignColumns: [adminMemberships.tenantId, adminMemberships.id] }),
  foreignKey({ name: 'ticket_events_tenant_id_ticket_id_fkey',
    columns: [table.tenantId, table.ticketId], foreignColumns: [tickets.tenantId, tickets.id] }),
  unique('ticket_events_tenant_id_id_key').on(table.tenantId, table.id),
  tenantPolicy(),
]).enableRLS();

export const evaluationEvents = keen.table('evaluation_events', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  evaluationId: uuid('evaluation_id').notNull(),
  eventType: text('event_type').$type<'EVALUATION_COMPLETED'>().default('EVALUATION_COMPLETED').notNull(),
  status: jobStatus().default('PENDING').notNull(),
  attemptCount: integer('attempt_count').default(0).notNull(),
  availableAt: instant('available_at').defaultNow().notNull(),
  leaseUntil: instant('lease_until'),
  leaseToken: uuid('lease_token'),
  lastError: text('last_error'),
  metrics: jsonb().$type<Record<string, unknown>>(),
  createdAt: instant('created_at').defaultNow().notNull(),
  processedAt: instant('processed_at'),
}, table => [
  index('evaluation_events_pending').on(table.tenantId, table.availableAt).where(sql`status = 'PENDING'`),
  index('evaluation_events_lease').on(table.tenantId, table.leaseUntil).where(sql`status = 'PROCESSING'`),
  check('evaluation_events_attempt_count_check', sql`(attempt_count >= 0)`),
  check('evaluation_events_event_type_check', sql`(event_type = 'EVALUATION_COMPLETED'::text)`),
  foreignKey({ name: 'evaluation_events_tenant_id_evaluation_id_fkey',
    columns: [table.tenantId, table.evaluationId], foreignColumns: [evaluations.tenantId, evaluations.id] }),
  unique('evaluation_events_tenant_id_evaluation_id_event_type_key').on(table.tenantId, table.evaluationId, table.eventType),
  unique('evaluation_events_tenant_id_id_key').on(table.tenantId, table.id),
  tenantPolicy(),
]).enableRLS();

export const securityAuditEvents = keen.table('security_audit_events', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id'),
  actorType: text('actor_type').$type<'ADMIN' | 'SERVICE' | 'SYSTEM'>().notNull(),
  actorId: uuid('actor_id'),
  action: varchar({ length: 100 }).notNull(),
  resourceType: varchar('resource_type', { length: 100 }).notNull(),
  resourceId: uuid('resource_id'),
  outcome: text().$type<'SUCCESS' | 'DENIED' | 'FAILURE'>().notNull(),
  metadata: jsonb().$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
}, table => [
  index('security_audit_recent').on(table.tenantId, table.createdAt.desc().nullsFirst()),
  index('auth_audit_recent').on(table.action, table.createdAt.desc().nullsFirst()).where(sql`tenant_id IS NULL`),
  check('security_audit_events_actor_type_check', sql`(actor_type = ANY (ARRAY['ADMIN'::text, 'SERVICE'::text, 'SYSTEM'::text]))`),
  check('security_audit_events_outcome_check', sql`(outcome = ANY (ARRAY['SUCCESS'::text, 'DENIED'::text, 'FAILURE'::text]))`),
  foreignKey({ name: 'security_audit_events_tenant_id_fkey',
    columns: [table.tenantId], foreignColumns: [tenants.id] }),
  unique('security_audit_events_tenant_id_id_key').on(table.tenantId, table.id),
  pgPolicy('platform_audit', { to: 'keen_app', using: sql`tenant_id IS NULL AND keen.is_platform_actor()`,
    withCheck: sql`tenant_id IS NULL AND (keen.is_platform_actor() OR action IN ('LOGIN_ATTEMPT','ACTIVATION_ATTEMPT','LOGIN','PASSWORD_ACTIVATED'))` }),
  pgPolicy('lookup_auth_attempts', { for: 'select', to: 'keen_lookup',
    using: sql`tenant_id IS NULL AND action IN ('LOGIN_ATTEMPT','ACTIVATION_ATTEMPT')` }),
  tenantPolicy(),
]).enableRLS();

/** Operator playground runs. Kept apart from live interactions so they never create tickets or count as production traffic. */
export const playgroundEvaluations = keen.table('playground_evaluations', {
  id: uuid().defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  assistantId: uuid('assistant_id'),
  adminUserId: uuid('admin_user_id').notNull(),
  agentId: varchar('agent_id', { length: 128 }),
  question: text().notNull(),
  decision: decision().notNull(),
  intent: varchar({ length: 100 }),
  conversationTone: varchar('conversation_tone', { length: 16 }),
  reasonCodes: jsonb('reason_codes').$type<ReasonCode[]>().default([]).notNull(),
  latencyMs: integer('latency_ms'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  estimatedInputCostUsd: numeric('estimated_input_cost_usd', { precision: 24, scale: 12 }),
  estimatedOutputCostUsd: numeric('estimated_output_cost_usd', { precision: 24, scale: 12 }),
  estimatedTotalCostUsd: numeric('estimated_total_cost_usd', { precision: 24, scale: 12 }),
  response: jsonb().$type<EvaluationResponse>().notNull(),
  createdAt: instant('created_at').defaultNow().notNull(),
}, table => [
  index('playground_evaluations_recent').on(table.tenantId, table.createdAt.desc().nullsFirst()),
  foreignKey({ name: 'playground_evaluations_tenant_id_fkey', columns: [table.tenantId], foreignColumns: [tenants.id] }),
  check('playground_evaluations_latency_check', sql`(latency_ms IS NULL OR latency_ms >= 0)`),
  tenantPolicy(),
]).enableRLS();

# KEEN — Multi-Tenant System Design and Data Model

See the [Phase 20 architecture addendum](PHASE_20_ASSURANCE.md) for the deployed evaluation assurance flow, migration 0013, requester authorization boundary, trace format and pricing semantics.

The [Phase 19 migration plan](PHASE_19_MIGRATION.md) describes the four-role, ten-table target and where the current system still uses legacy tables. As shipped in this increment, guided RETRY persists a deterministic `reframedQuestion`, the interaction question remains immutable until retention expiry, and the worker purges both together. Browser tabs select separate HttpOnly refresh cookies through non-secret session identifiers. Organization administrators can see department aggregates. Sensitive departments, personal-record and critical tickets are excluded from their ticket list, detail and event endpoints.

The [conversation evaluation report](CONVERSATION_EVALUATION.md) supersedes older session and cache descriptions. Migration 0012 adds ordered, scoped chatbot context in existing tables. L0 resolves bounded context before stateless L3. Redis is an optional version-aware cache. PostgreSQL remains authoritative.

**Status:** Proposed implementation baseline  
**Architecture:** Node.js / TypeScript · LangGraph.js · PostgreSQL  
**Scope:** Knowledge-base-independent answer evaluation, internal department ticket management, and asynchronous analytics

---

## 1. Overview

KEEN is an answer-quality decision engine that integrates with existing enterprise AI assistants such as NOVA. It evaluates a supplied question and generated answer, returns an explainable `RESOLVE`, `RETRY`, or `ESCALATE` verdict, and creates an internal support ticket only when escalation is required.

The design follows the Keep It Simple (KISS) principle. It does not require access to the source assistant's knowledge base. Optional source evidence can strengthen evaluation, but the engine does not claim factual correctness without appropriate evidence.

### 1.1 Finalized requirements

| Requirement | Architecture decision |
|---|---|
| Backend | Node.js + TypeScript |
| Orchestration | LangGraph.js StateGraph |
| Database | PostgreSQL, shared schema with strict tenant isolation |
| Administrator authentication | Invitation-only administrator accounts; secure sessions |
| Administrator authorization | Tenant membership, roles, and department grants |
| Assistant authentication | Tenant-specific, scoped, revocable API credentials |
| Employee login | Not supported or required |
| L3 | Stateless, in-memory context enrichment |
| L4 | Gemini Decision 1, subject to validation against the evaluation corpus |
| L5 | Deterministic contract compilation and decision recommendation |
| L6 | Finalize decision, persist evaluation, and create internal tickets only on escalation |
| L7 | Independent asynchronous telemetry and historical analytics |
| Vector database / semantic search | On hold; not part of the current design |
| Knowledge-base dependency | None; source evidence is optional |
| Ticket management | Internal HR, IT, and other department workspaces |
| Redis | Distributed rate limiting, model concurrency governance, optional configuration caching and event notification |

### 1.2 Non-goals for the current implementation

- Employee accounts, public signup, or an employee-facing KEEN frontend.
- Vector stores, embeddings, historical semantic retrieval, or knowledge-base synchronization.
- Separate databases or codebases for each tenant or department.
- Custom ML training, separate sentiment analysis models, or additional judging agents.
- External ticketing systems or a separate ticket dispatch queue for internal tickets.
- Regenerating the original assistant's answers inside KEEN.
- Guaranteeing factual correctness from question and answer alone.

---

## 2. System architecture

```mermaid
flowchart TD
    A[Enterprise AI assistant] -->|Scoped API credential| L0[L0: Ingress and authentication]
    L0 -->|Accepted request| L1[L1: Safety gate]
    L0 -->|Invalid or unauthorized| REJ[Reject request]
    L1 -->|Critical concern| L6[L6: Finalize and persist]
    L1 -->|Safe| L2[L2: Deterministic fast paths]
    L2 -->|Conclusive and eligible| L6
    L2 -->|Needs evaluation| L3[L3: In-memory context enrichment]
    L3 --> L4[L4: Decision judge]
    L4 -->|Judge failure| L6
    L4 --> L5[L5: Contract compiler]
    L5 --> L6
    L6 --> PG[(PostgreSQL transaction)]
    PG --> R[Return resolve / retry / escalate]
    PG -.->|Durable evaluation event| L7[L7: Independent analytics worker]
    L7 --> AN[Dashboard analytics]
    PG --> T[Internal department tickets]
    T --> HR[HR workspace]
    T --> IT[IT workspace]
    T --> O[Other authorized department workspaces]
```

The synchronous evaluation graph ends at L6. L7 is not awaited by the HTTP request. L6 must durably commit the decision, retry state, any required ticket, and an analytics event before reporting success. L7 independently consumes committed events; it may begin before or after the HTTP response is sent, but its processing never blocks that response.

### 2.1 Layer responsibilities

| Layer | Responsibility | Dependencies | Execution |
|---|---|---|---|
| L0 — Ingress | Authentication, authorization, schema validation, tenant context, rate limits, idempotency reservation, deadline | PostgreSQL, Redis where used | Synchronous |
| L1 — Safety | Critical safety detection; bypass ordinary quality processing for safety escalations | Rules + validated safety classifier | Synchronous |
| L2 — Fast paths | Strict greeting/acknowledgement checks and unambiguous non-answers; no personal-data or safety bypass | TypeScript | Synchronous |
| L3 — Context enrichment | Candidate topics, compound clauses, explicit format constraints, supplied context preparation | TypeScript only | Synchronous |
| L4 — Decision judge | Intent, relevance, completeness, personal-record dependency, clause coverage, department recommendation | Gemini Decision 1 | Synchronous |
| L5 — Contract compiler | Select applicable clauses, apply precedence and reason templates, recommend verdict | TypeScript | Synchronous |
| L6 — Decision finalization | Enforce retry and safety policies, persist final verdict, create ticket only on escalation | PostgreSQL transaction | Synchronous |
| L7 — Telemetry and analytics | Historical variance, repeated questions, potential knowledge gaps, costs, timings and dashboard metrics | Independent PostgreSQL-backed worker | Asynchronous |

### 2.2 LangGraph execution pattern

Retain the existing dual-interface pattern:

```ts
execute(input, dependencies): Promise<Output>
node(state): Promise<Partial<KeenGraphState>>
```

Each node remains independently testable through its `eval.ts` harness. External dependencies should be injectable. Compile the StateGraph once at application startup and keep state request-scoped. Nodes must not call downstream nodes directly.

```ts
graph.addEdge("layer6_router_actions", END);

const result = await compiledGraph.invoke(input);
return res.json(result.response);
```

L7 is a separate worker, not a node awaited in this graph. Do not rely on an unawaited in-process promise to guarantee analytics processing.

### 2.3 L3 is stateless

L3 receives bounded, screened context through graph state. On the normal path it calls the structured intent extractor or reuses its validated result. L4 checks applicability against the original request. Database, Redis and vector access stay outside L3.

Example input:

```json
{
  "question": "Explain the training and security policies in a table.",
  "answer": "Employees must use strong passwords."
}
```

Example output:

```json
{
  "isCompoundQuestion": true,
  "candidateTopics": ["training policy", "security policy"],
  "requestedFormat": "TABLE",
  "candidateClauses": [
    "Explains the training policy",
    "Explains the security policy",
    "Presents the information in a table"
  ],
  "sourceContextAvailable": false
}
```

L4 validates applicability and coverage of candidate clauses. Do not blindly split established phrases such as “health and safety” into separate mandatory requirements. Benchmark whether L3 improves multi-part question accuracy; merge it into L4 preparation if it provides no measurable benefit.

### 2.4 Knowledge-base independence

KEEN evaluates whether the response meets the user's intent. Optional supporting evidence may be evaluated for grounding and contradictions. Without trusted current evidence, factual verification remains `NOT_EVALUATED` or `UNCERTAIN`.

For example, an annual leave answer of 24 days for one tenant and 18 days for another may both satisfy the requested answer structure. Neither value can be independently confirmed from the question and answer alone.

Personal questions require authorized, current evidence for the relevant subject. The source assistant's external requester identifier is not itself proof of employee identity or authority. Historical answers are never used as proof of current personal or company-specific facts.

---

## 3. Multi-tenant architecture

Use a single application and shared PostgreSQL database/schema. The evaluation code, model integration, intent templates, and reason codes are common. Every tenant has separate administrators, departments, assistants, credentials, policies, conversations, interactions, evaluations, tickets, and analytics.

```mermaid
flowchart LR
    A[Tenant A: NOVA + HR / IT admins] --> S[Shared KEEN API]
    B[Tenant B: Assistants + department admins] --> S
    S --> P[(Shared PostgreSQL with tenant RLS)]
    P --> DA[Tenant A scoped records]
    P --> DB[Tenant B scoped records]
```

Tenant identity is derived from authenticated credentials or validated administrator membership, never from an arbitrary request field. All database queries, cache keys, rate limits, event payloads, and resource relationships must respect tenant boundaries. Department-level restrictions are additional to tenant isolation.

### 3.1 Shared versus tenant-specific configuration

| Shared | Tenant-specific |
|---|---|
| Evaluation pipeline and decision rules | Department names and routing descriptions |
| Core safety and personal-record safeguards | Default and safety escalation destinations |
| Intent/contract and reason-code registries | Retry limits and permitted evaluation policy settings |
| Decision model integration | Assistant registrations and credentials |
| Ticket lifecycle rules | Administrator membership and grants |
| Frontend components | Interaction history, tickets and analytics |

Mandatory safety and personal-evidence protections cannot be weakened through tenant configuration.

---

## 4. Authentication

### 4.1 Human administrator authentication

The frontend is for authorized administrators only. No employee registration or login is provided.

For the MVP, use invitation-only administrator accounts, Argon2id password hashing, short-lived access tokens and revocable refresh sessions. A managed OIDC provider such as Microsoft Entra ID can be used instead if available, and is preferable for enterprise MFA and SSO. Local authentication is the baseline assumption in the schema below.

Login flow:

1. Validate credentials, account status, and activation.
2. Resolve the administrator's active tenant membership and permissions.
3. Issue a short-lived access token and securely stored refresh session.
4. Authorize every request against the current membership and department grants.
5. Support logout, refresh-token rotation, session revocation and switching only to authorized tenants.

For browser sessions, use secure HttpOnly cookies where appropriate, SameSite settings, CSRF protection, HTTPS, and restricted CORS. Validate JWT signature, issuer, audience, expiry and relevant session/membership status. Do not rely on stale JWT role claims alone after access has been revoked.

### 4.2 Machine-to-machine assistant authentication

Each registered assistant has its own scoped, revocable API credential. The backend generates a high-entropy random secret, stores only its secure hash or keyed digest, and displays the full credential once. A public key prefix enables lookup. Support rotation, expiration and revocation.

```http
POST /api/v1/evaluate
Authorization: Bearer keen_live_<secret>
Content-Type: application/json
```

```json
{
  "requestId": "REQ-1001",
  "sessionId": "NOVA-SESSION-101",
  "externalRequesterId": "EMP-123",
  "question": "How many leaves do I have?",
  "answer": "I cannot access your leave records."
}
```

Trusted context established by middleware:

```json
{
  "actorType": "SERVICE",
  "tenantId": "TENANT-A",
  "assistantId": "NOVA",
  "credentialId": "CRED-101",
  "scopes": ["evaluation:create"]
}
```

Identifiers in examples are illustrative; use UUIDs where the schema specifies UUID. A source assistant must not gain administrator access or impersonate a different tenant. `externalRequesterId` is a reference in the source system, not a KEEN login identity.

---

## 5. Authorization and RBAC

Use generic administrator roles rather than hardcoding every department as a new role.

| Role / actor | Responsibility |
|---|---|
| PLATFORM_ADMIN | Onboard tenants and manage platform configuration; no implicit access to confidential tenant content |
| TENANT_ADMIN | Manage tenant settings, administrators, departments and assistant credentials |
| DEPARTMENT_ADMIN | View/manage tickets within explicitly assigned departments |
| SERVICE | Submit evaluations through an authenticated assistant integration |
| SYSTEM | Internal execution identity for L6 and trusted workers; not a login role |

`department_grants` provides `VIEW` or `MANAGE` access for department administrators. A tenant administrator can invite a department administrator and assign its initial grant in one transaction. Tenant administrators can read all tickets in their own organization, including HR and safety escalations. General interaction browsing remains separately authorized.

### 5.1 Permission matrix

| Permission | Platform admin | Tenant admin | Department admin | Assistant |
|---|---|---|---|---|
| Create tenants | Yes | No | No | No |
| Manage tenant settings | Platform scope | Own tenant | No | No |
| Manage departments / admins | No by default | Own tenant | No | No |
| Manage assistant credentials | No by default | Own tenant | No | No |
| Submit live evaluations | No | No | No | With scope |
| Create tickets directly | No | No | No | No |
| View ticket content | No | Own tenant, read-only | Authorized departments | No |
| Resolve tickets / add notes | No | No | Active MANAGE grant for the ticket department | No |
| View analytics | Platform aggregates only | Authorized tenant aggregates | Authorized department | No |
| Access another tenant's data | No implicit access | No | No | No |

Only internal L6 processing creates escalation tickets. An assistant's evaluation scope permits evaluation, not arbitrary ticket creation. A model output never grants privileges or chooses the tenant.

---

## 6. Database model overview

**Recommended baseline: 15 tables.** Fourteen core tables plus one security audit table. The count assumes local administrator authentication. If managed SSO is adopted, some local authentication fields or tables may change.

| Category | Tables | Count |
|---|---|---:|
| Organization | `tenants`, `departments` | 2 |
| Authentication and authorization | `admin_users`, `admin_memberships`, `department_grants`, `admin_sessions` | 4 |
| Assistant integration | `assistants`, `assistant_credentials` | 2 |
| Evaluation | `conversation_sessions`, `interactions`, `evaluations` | 3 |
| Ticket management | `tickets`, `ticket_events` | 2 |
| Asynchronous processing | `evaluation_events` | 1 |
| Security auditing | `security_audit_events` | 1 |
| **Total** | | **15** |

No employee table, vector store, knowledge-base document table, separate HR/IT ticket tables, or external ticket outbox is required.

### 6.1 Conceptual ER diagram

```mermaid
erDiagram
    TENANTS ||--o{ DEPARTMENTS : defines
    TENANTS ||--o{ ADMIN_MEMBERSHIPS : contains
    ADMIN_USERS ||--o{ ADMIN_MEMBERSHIPS : holds
    ADMIN_USERS ||--o{ ADMIN_SESSIONS : authenticates
    ADMIN_MEMBERSHIPS ||--o{ ADMIN_SESSIONS : scopes
    ADMIN_MEMBERSHIPS ||--o{ DEPARTMENT_GRANTS : receives
    DEPARTMENTS ||--o{ DEPARTMENT_GRANTS : authorizes
    TENANTS ||--o{ ASSISTANTS : registers
    ASSISTANTS ||--o{ ASSISTANT_CREDENTIALS : authenticates
    ASSISTANTS ||--o{ CONVERSATION_SESSIONS : owns
    CONVERSATION_SESSIONS ||--o{ INTERACTIONS : contains
    INTERACTIONS ||--o{ EVALUATIONS : attempts
    ASSISTANT_CREDENTIALS ||--o{ EVALUATIONS : submitted_by
    INTERACTIONS ||--o| TICKETS : escalates_to
    EVALUATIONS ||--o| TICKETS : triggers
    DEPARTMENTS ||--o{ TICKETS : handles
    ADMIN_MEMBERSHIPS o|--o{ TICKETS : assigned_to
    TICKETS ||--o{ TICKET_EVENTS : records
    EVALUATIONS ||--o{ EVALUATION_EVENTS : emits
    TENANTS o|--o{ SECURITY_AUDIT_EVENTS : scopes
```

All tenant-owned relationships must additionally enforce matching tenant IDs. The ER diagram is conceptual; detailed ownership and consistency constraints are specified below.

### 6.2 Schema conventions

- Primary identifiers: UUID unless stated otherwise.
- Times: `TIMESTAMPTZ`, stored consistently in UTC.
- Tenant-owned rows: `tenant_id NOT NULL`, except explicitly platform-scoped session/audit records.
- Every tenant-owned referenced entity must have a unique `(tenant_id, id)` key in addition to its primary key.
- Use tenant-scoped foreign keys, plus assistant/interaction ownership constraints where necessary.
- Enumerations may be PostgreSQL ENUMs or constrained text columns; use the same domain types in TypeScript.
- Use JSONB for flexible structured data, with application schema validation and safe defaults.
- Retain historical audit records according to tenant retention policy; avoid uncontrolled cascading deletion.
- Unless explicitly nullable, required business fields are non-null. Pending evaluation rows necessarily allow result-only columns to be null until completion.

---

## 7. Organization tables

### Table 1 — `tenants`

Represents each registered organization.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| name | VARCHAR(150) | NOT NULL |
| slug | VARCHAR(100) | UNIQUE, NOT NULL |
| status | ENUM | ACTIVE, SUSPENDED, INACTIVE |
| settings | JSONB | NOT NULL |
| config_version | INTEGER | Default 1 |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

Example settings:

```json
{
  "maxRetries": 1,
  "evaluationTimeoutMs": 1000,
  "allowIntentOnlyResolution": true,
  "requirePersonalEvidence": true,
  "requestsPerMinute": 1000,
  "maxConcurrentEvaluations": 20,
  "dataRetentionDays": 90
}
```

These are illustrative initial values, not validated production limits. Core safety protections cannot be disabled by tenant settings.

### Table 2 — `departments`

Tenant-specific ticket destinations and routing descriptions.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| code | VARCHAR(50) | Unique within tenant |
| name | VARCHAR(100) | NOT NULL |
| description | TEXT | Routing context |
| is_default | BOOLEAN | Default false |
| is_safety_destination | BOOLEAN | Default false |
| is_sensitive | BOOLEAN | Default false |
| is_active | BOOLEAN | Default true |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

| Tenant | Code | Name | Routing description |
|---|---|---|---|
| A | HR | Human Resources | Leave, benefits, employee policies |
| A | IT | IT Support | Hardware, software, VPN and access |
| A | PAYROLL | Payroll | Salary and payslips |
| A | SUPPORT | General Support | Unclassified requests |
| A | HR_SAFETY | Employee Safety | Critical concerns |
| B | PEOPLE_OPS | People Operations | HR-related requests |

Constraints: `UNIQUE(tenant_id, code)`; enforce at most one active default and one active safety destination per tenant with partial unique indexes, and verify their presence before tenant activation. Restrict deactivation of required destinations unless replacements are configured.

---

## 8. Authentication and authorization tables

### Table 3 — `admin_users`

Human administrator login identities only; global identity separated from tenant membership.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| email | VARCHAR(255) | Case-insensitive UNIQUE |
| full_name | VARCHAR(150) | NOT NULL |
| password_hash | TEXT | Never plaintext; local auth only |
| is_platform_admin | BOOLEAN | Default false |
| status | ENUM | INVITED, ACTIVE, DISABLED |
| email_verified_at | TIMESTAMPTZ | Nullable |
| last_login_at | TIMESTAMPTZ | Nullable |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

For managed SSO, use a verified provider subject/issuer mapping rather than relying on email as a permanent identity. Local accounts need secure activation and password reset mechanisms; never distribute plaintext passwords.

### Table 4 — `admin_memberships`

Tenant membership and administrator role.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| admin_user_id | UUID | FK → admin_users |
| role | ENUM | TENANT_ADMIN, DEPARTMENT_ADMIN |
| status | ENUM | ACTIVE, REVOKED |
| created_by_admin_id | UUID | FK → admin_users; bootstrap actor may be null |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

Unique constraint: `UNIQUE(tenant_id, admin_user_id)`.

### Table 5 — `department_grants`

Explicit department access for a tenant membership.

| Column | Data type | Constraint / purpose |
|---|---|---|
| tenant_id | UUID | FK → tenants |
| membership_id | UUID | Tenant-scoped FK → admin_memberships |
| department_id | UUID | Tenant-scoped FK → departments |
| access_level | ENUM | VIEW, MANAGE |
| created_by_admin_id | UUID | FK → admin_users |
| created_at | TIMESTAMPTZ | NOT NULL |

Primary key: `PRIMARY KEY(tenant_id, membership_id, department_id)`.

Example: Membership 101 can manage HR; membership 102 can manage IT; membership 103 can view HR and manage Payroll.

### Table 6 — `admin_sessions`

Administrator refresh sessions and revocation.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | Nullable only for platform-only sessions |
| admin_user_id | UUID | FK → admin_users |
| membership_id | UUID | Nullable only for platform-only sessions |
| refresh_token_hash | TEXT | UNIQUE |
| expires_at | TIMESTAMPTZ | NOT NULL |
| last_used_at | TIMESTAMPTZ | Nullable |
| revoked_at | TIMESTAMPTZ | Nullable |
| created_at | TIMESTAMPTZ | NOT NULL |

Enforce that a tenant-scoped session's membership belongs to both the administrator and the tenant. A platform-only session has neither a tenant ID nor a membership ID and requires platform privilege. Rotate refresh tokens and revoke sessions upon account or membership deactivation. If implementing refresh-token reuse detection, retain token family/rotation information in this table or the chosen auth provider.

For email invitations or password resets, a secure single-use token mechanism is required if those features are implemented. A dedicated invitation/reset table or managed identity provider is an optional extension beyond the 15-table baseline.

---

## 9. Assistant integration tables

### Table 7 — `assistants`

Registered source assistants such as NOVA.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| name | VARCHAR(150) | NOT NULL |
| code | VARCHAR(100) | Unique within tenant |
| description | TEXT | Nullable |
| status | ENUM | ACTIVE, DISABLED |
| created_by_membership_id | UUID | Tenant-scoped FK → admin_memberships |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

Unique constraint: `UNIQUE(tenant_id, code)`.

### Table 8 — `assistant_credentials`

Machine-to-machine credentials; secrets are never stored in plaintext.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| assistant_id | UUID | Tenant-scoped FK → assistants |
| key_prefix | VARCHAR(50) | UNIQUE |
| secret_hash | TEXT | NOT NULL |
| scopes | TEXT[] | Allowed API operations |
| status | ENUM | ACTIVE, REVOKED |
| expires_at | TIMESTAMPTZ | Nullable |
| last_used_at | TIMESTAMPTZ | Nullable |
| created_by_membership_id | UUID | Tenant-scoped FK → admin_memberships |
| created_at | TIMESTAMPTZ | NOT NULL |
| revoked_at | TIMESTAMPTZ | Nullable |

Example scope: `evaluation:create`. An optional read scope may permit the assistant to retrieve its own evaluations. Ticket administration, tenant management and administrator creation are not assistant permissions.

Credential resolution requires an active tenant, active assistant, active nonexpired credential, and required scope. Use a narrowly scoped credential lookup mechanism before tenant context has been established; it must not expose unrestricted tenant business data.

---

## 10. Evaluation and interaction tables

A conversation contains logical user interactions. Each interaction contains one or more evaluation attempts. Retries create new evaluation records, not new logical interactions. A logical interaction can create at most one escalation ticket under the current policy.

```mermaid
flowchart TD
    S[Conversation session] --> I1[Interaction 1]
    S --> I2[Interaction 2]
    I1 --> E1[Attempt 0: RETRY]
    I1 --> E2[Attempt 1: RESOLVE]
    I2 --> E3[Attempt 0: ESCALATE]
    E3 --> T[Internal HR ticket]
```

### Table 9 — `conversation_sessions`

Conversation identity from the source assistant; no employee account exists in KEEN.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| assistant_id | UUID | Tenant-scoped FK → assistants |
| external_session_id | VARCHAR(255) | NOT NULL |
| external_requester_id | VARCHAR(255) | Nullable source-system reference |
| created_at | TIMESTAMPTZ | NOT NULL |
| last_activity_at | TIMESTAMPTZ | NOT NULL |

Unique constraint: `UNIQUE(tenant_id, assistant_id, external_session_id)`.

The source assistant is responsible for unique session IDs within its namespace. Validate ownership when accepting subsequent requests. Never treat the external requester reference as an authenticated employee identity. Reject or explicitly handle requester changes within an existing session rather than silently mixing different users' conversations.

### Table 10 — `interactions`

The original logical user question, including its retry lifecycle.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| assistant_id | UUID | Tenant-scoped FK → assistants |
| session_id | UUID | Tenant-scoped FK → conversation_sessions |
| question | TEXT | NOT NULL |
| question_hash | VARCHAR(64) | Exact-repeat analytics only; may be populated asynchronously |
| external_requester_id | VARCHAR(255) | Nullable; source-system reference |
| status | ENUM | PENDING, RETRY_PENDING, RESOLVED, ESCALATED |
| retry_count | INTEGER | Default 0; server-maintained |
| max_retries | INTEGER | Evaluation policy snapshot |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |

The question hash is for L7 analytics only, not for real-time historical comparison. It does not anonymize the underlying question; restrict access and consider a tenant-keyed HMAC for sensitive analytics. Avoid cross-tenant hash matching.

Example:

```json
{
  "id": "INT-1001",
  "tenantId": "TENANT-A",
  "assistantId": "NOVA",
  "sessionId": "SESSION-101",
  "question": "What is the training and security policy?",
  "status": "RETRY_PENDING",
  "retryCount": 0,
  "maxRetries": 1
}
```

A regenerated answer must reference the original interaction. Validate tenant, assistant, session, and permitted interaction state. The backend allocates attempt numbers; never rely on a caller-supplied retry count. Enforce nonnegative retry limits and counts.

### Table 11 — `evaluations`

One row per accepted evaluation attempt, including its reserved processing state and final verdict.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| assistant_id | UUID | Tenant-scoped FK → assistants |
| interaction_id | UUID | Tenant-scoped FK → interactions |
| credential_id | UUID | Tenant-scoped FK → assistant_credentials for live service requests |
| request_id | VARCHAR(255) | Idempotency key within tenant and assistant |
| request_fingerprint | VARCHAR(64) | Detect conflicting duplicate request payloads |
| attempt_number | INTEGER | Server-allocated, 0-based |
| answer | TEXT | Assistant-generated answer |
| processing_status | ENUM | PENDING, COMPLETED, FAILED |
| source_evidence | JSONB | Optional, minimized and authorized evidence |
| intent | VARCHAR(100) | Classified intent |
| scope | ENUM | GENERAL, CONTEXTUAL, PERSONAL, UNKNOWN |
| department_id | UUID | Nullable tenant-scoped FK → departments |
| decision | ENUM | RESOLVE, RETRY, ESCALATE; null while pending |
| priority | ENUM | NORMAL, HIGH, CRITICAL |
| reason_codes | JSONB | Machine-readable reason codes |
| reason_message | TEXT | Human-readable explanation |
| contract_clauses | JSONB | Applicable requirements and pass/fail/uncertain statuses |
| model_probabilities | JSONB | Decision model output |
| factual_verification | ENUM | NOT_EVALUATED, SUPPORTED, CONTRADICTED, UNCERTAIN |
| completed_layer | SMALLINT | Last synchronous node executed, usually 6 |
| evaluator_version | VARCHAR(100) | Model and evaluator release identifier |
| policy_version | INTEGER | Evaluation configuration version |
| retry_instruction | TEXT | Nullable |
| latency_ms | INTEGER | Total server-side evaluation latency |
| node_trace | JSONB | Per-node execution trace |
| input_tokens | INTEGER | Model input usage, nullable if unavailable |
| created_at | TIMESTAMPTZ | Reservation time |
| completed_at | TIMESTAMPTZ | Nullable until terminal processing |

Required unique constraints:

```sql
UNIQUE (tenant_id, assistant_id, request_id);
UNIQUE (tenant_id, interaction_id, attempt_number);
```

The first constraint prevents duplicate requests. The second prevents duplicate retry attempts. Additionally, enforce that credentials and interactions belong to the specified assistant; use composite foreign keys involving the tenant and assistant where required. Completed rows must have a valid decision, priority, reason, and completion timestamp. Accepted requests that encounter a judge outage should normally complete with an escalation, rather than end with a failed evaluation and no ticket.

Reserve the evaluation before the model call. For crash recovery, add a processing lease (e.g., `lease_until` and an ownership/fencing token) to this table or use an equivalent durable mechanism. Do not hold a database transaction open across model inference. This recovery mechanism is a required implementation detail, not a new business table.

For simulation/replay, use an isolated test path that cannot mutate live interaction state or create real tickets. If simulated evaluations must be persisted, explicitly model the execution mode and administrator actor; do not fabricate an assistant credential. The baseline above primarily represents live evaluations.

Example completed evaluation:

```json
{
  "id": "EVAL-1001",
  "tenantId": "TENANT-A",
  "interactionId": "INT-1001",
  "assistantId": "NOVA",
  "attemptNumber": 0,
  "intent": "POLICY_LOOKUP",
  "scope": "GENERAL",
  "decision": "RETRY",
  "priority": "NORMAL",
  "reasonCodes": ["INCOMPLETE_ANSWER"],
  "reasonMessage": "The training policy is missing.",
  "contractClauses": [
    {"requirement": "Explain the training policy", "status": "NOT_MET"},
    {"requirement": "Explain the security policy", "status": "MET"}
  ],
  "factualVerification": "NOT_EVALUATED",
  "completedLayer": 6,
  "latencyMs": 420
}
```

JSONB avoids separate tables for every clause, probability or node trace. Restrict evidence and trace access, redact sensitive content and do not store complete HRMS records by default.

---

## 11. Ticket management tables

### Table 12 — `tickets`

L6 creates an internal ticket only when an authorized live evaluation reaches the final `ESCALATE` verdict. The ticket is committed before its reference is returned to the source assistant.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| ticket_number | VARCHAR(50) | Unique within tenant |
| interaction_id | UUID | Tenant-scoped FK → interactions |
| evaluation_id | UUID | Tenant-scoped FK → evaluations |
| department_id | UUID | Tenant-scoped FK → departments |
| assigned_to_membership_id | UUID | Nullable tenant-scoped FK → admin_memberships |
| title | VARCHAR(255) | NOT NULL; concise, privacy-aware summary |
| priority | ENUM | NORMAL, HIGH, CRITICAL |
| status | ENUM | OPEN, IN_PROGRESS, RESOLVED, CLOSED |
| created_by_type | ENUM | SYSTEM |
| version | INTEGER | Default 1; optimistic concurrency |
| resolution_summary | TEXT | Nullable until resolution; mandatory on resolution |
| resolved_by_membership_id | UUID | Nullable tenant-scoped FK |
| closed_by_membership_id | UUID | Nullable tenant-scoped FK |
| created_at | TIMESTAMPTZ | NOT NULL |
| updated_at | TIMESTAMPTZ | NOT NULL |
| resolved_at | TIMESTAMPTZ | Nullable |
| closed_at | TIMESTAMPTZ | Nullable |

Unique constraints:

```sql
UNIQUE (tenant_id, ticket_number);
UNIQUE (tenant_id, interaction_id);
```

The second constraint prevents duplicate tickets for the same logical interaction. Verify that the triggering evaluation belongs to that interaction and has a committed escalation verdict. Verify that the assignee has active MANAGE access to the assigned department. Generate ticket numbers through a concurrency-safe sequence or another unique allocation strategy; do not use `COUNT(*) + 1`.

The linked interaction and evaluation contain the original question, answer, requester reference, reasons and failed contract clauses. Retrieve these through authorization-scoped joins; there is no need to duplicate them in the ticket row.

Example:

```json
{
  "ticketNumber": "KEEN-1042",
  "tenantId": "TENANT-A",
  "department": "HR",
  "sourceAssistant": "NOVA",
  "requesterReference": "EMP-123",
  "title": "Employee leave balance unavailable",
  "priority": "NORMAL",
  "status": "OPEN",
  "createdByType": "SYSTEM",
  "question": "How many leaves do I have?",
  "answer": "I cannot access your leave records.",
  "escalationReason": "Authorized employee-specific records are required."
}
```

The example includes joined fields for display; they are not all stored on the ticket row.

### Table 13 — `ticket_events`

Append-only ticket activity history, including notes, assignments and status changes. This also replaces a separate notes table.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| ticket_id | UUID | Tenant-scoped FK → tickets |
| actor_type | ENUM | SYSTEM, ADMIN |
| actor_membership_id | UUID | Nullable for SYSTEM; required for ADMIN |
| event_type | ENUM | Ticket event type |
| note | TEXT | Nullable; required for applicable events |
| previous_values | JSONB | Relevant previous values only |
| new_values | JSONB | Relevant new values only |
| created_at | TIMESTAMPTZ | NOT NULL |

```ts
enum TicketEventType {
  CREATED = "CREATED",
  ASSIGNED = "ASSIGNED",
  REASSIGNED = "REASSIGNED",
  NOTE_ADDED = "NOTE_ADDED",
  STATUS_CHANGED = "STATUS_CHANGED",
  RESOLVED = "RESOLVED",
  CLOSED = "CLOSED",
  REOPENED = "REOPENED"
}
```

Ticket mutation and the corresponding audit event must be committed in the same transaction. Administrators cannot edit or delete historical audit events through normal ticket endpoints. Retention/purge procedures remain separately controlled.

Illustrative lifecycle:

1. 10:00 — KEEN creates an HR ticket due to unavailable personal records.
2. 10:05 — An authorized HR administrator takes ownership.
3. 10:20 — The administrator verifies the relevant records and communicates the resolution through an appropriate source-system or internal channel.
4. 10:25 — The administrator records resolution notes and closes the ticket.

KEEN does not authenticate the employee or automatically send the resolution to them in the current scope. The source-system contact workflow is an integration/department process. Avoid putting unnecessary salary, health or other sensitive details into notes.

---

## 12. Asynchronous processing and security auditing

### Table 14 — `evaluation_events`

Durable work queue for L7. Insert the event in the same transaction that completes an evaluation. PostgreSQL is the source of truth; Redis Streams may optionally notify the worker but are not required for durability.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | FK → tenants |
| evaluation_id | UUID | Tenant-scoped FK → evaluations |
| event_type | VARCHAR(100) | e.g., EVALUATION_COMPLETED |
| status | ENUM | PENDING, PROCESSING, COMPLETED, FAILED |
| attempt_count | INTEGER | Default 0 |
| available_at | TIMESTAMPTZ | Next eligible processing time |
| lease_until | TIMESTAMPTZ | Nullable; recover abandoned work |
| last_error | TEXT | Nullable; sanitized |
| created_at | TIMESTAMPTZ | NOT NULL |
| processed_at | TIMESTAMPTZ | Nullable |

Recommended unique constraint: `UNIQUE(tenant_id, evaluation_id, event_type)` for the current event types.

Example:

```json
{
  "eventType": "EVALUATION_COMPLETED",
  "tenantId": "TENANT-A",
  "evaluationId": "EVAL-1001",
  "status": "PENDING"
}
```

The independent worker claims eligible rows in bounded batches, using transactional claims (such as `FOR UPDATE SKIP LOCKED`) and renewable leases if needed. Process events idempotently; recover expired leases, retry transient failures with backoff, and expose permanently failed events for operator review. Worker access must be narrowly scoped and auditable. If a worker needs to discover events across tenants, use a dedicated job-claim mechanism rather than granting unrestricted access to all tenant business data.

L7 responsibilities:

- Exact repeated-question analysis and session patterns.
- Historical answer variance across comparable contexts, not proof of incorrectness.
- Repeated non-answers and potential knowledge gaps.
- Decision distribution, retry recovery, failure reasons, latency and cost.
- Dashboard aggregations and operational monitoring.
- Exclusion of safety-related requests from ordinary knowledge-gap analytics.

No semantic search or embeddings are required. Dashboards can initially query PostgreSQL directly; introduce materialized views or aggregate tables only when measured query costs warrant them. L7 does not alter a completed verdict or create tickets automatically in this design.

### Table 15 — `security_audit_events`

Tracks security-sensitive actions and authorization outcomes independently of ticket history.

| Column | Data type | Constraint / purpose |
|---|---|---|
| id | UUID | PK |
| tenant_id | UUID | Nullable for platform-only events |
| actor_type | ENUM | ADMIN, SERVICE, SYSTEM; unauthenticated failures may lack actor identity |
| actor_id | UUID | Nullable; actor type determines meaning |
| action | VARCHAR(100) | e.g., CREDENTIAL_REVOKED |
| resource_type | VARCHAR(100) | Resource category |
| resource_id | UUID | Nullable |
| outcome | ENUM | SUCCESS, DENIED, FAILURE |
| metadata | JSONB | Sanitized security context |
| created_at | TIMESTAMPTZ | NOT NULL |

Record administrator login attempts, membership and department grant changes, credential creation/revocation, tenant suspension, unauthorized access, and privileged configuration changes. Do not record raw API keys, passwords, refresh tokens, full employee questions, or confidential model inputs. Limit audit access to authorized operators.

---

## 13. Authenticated evaluation and ticket creation

### 13.1 API input contract

```ts
interface EvaluationRequest {
  requestId: string;
  sessionId: string;
  externalRequesterId?: string;
  interactionId?: string; // Present for an authorized retry
  question: string;
  answer: string;
  conversationHistory?: ConversationTurn[];
  sourceContext?: SourceEvidence[];
}
```

Validate length limits, request shape, ownership of retries, and optional evidence structure. Assistant and tenant identity come from authentication, not from the payload. If supplied for compatibility, those identifiers must match the authenticated identity and must never override it. Optional evidence is untrusted until its provenance, authority and freshness have been established where required.

### 13.2 Trusted authentication contexts

```ts
interface AssistantAuthContext {
  actorType: "SERVICE";
  tenantId: string;
  assistantId: string;
  credentialId: string;
  scopes: string[];
}

interface AdminAuthContext {
  actorType: "ADMIN";
  adminUserId: string;
  tenantId: string;
  membershipId: string;
  role: "TENANT_ADMIN" | "DEPARTMENT_ADMIN";
  departmentGrants: DepartmentGrant[];
}
```

Platform administration uses a separately validated platform context. These contexts are constructed by server middleware, not user JSON or model output, and should not contain raw credential secrets. Restrict the state passed to L4 to the minimum evaluation data needed by the model.

### 13.3 L0 request reservation

- Authenticate tenant, assistant and credential; verify scope `evaluation:create`.
- Validate request and establish tenant rate/concurrency limits and a request deadline.
- Find or create the authorized conversation and interaction.
- Reserve the idempotency key and attempt number in a short database transaction.
- For an identical completed request, return its stored response. For an identical in-flight request, return an agreed pending/retry response or coalesce within the deadline. Reject the same key with different content (e.g., HTTP 409).
- Reserve attempts atomically; prevent parallel retries for the same interaction and prevent retries after terminal resolution/escalation.
- Release the transaction before invoking external models.

Crash recovery must discover accepted but unfinished reservations and safely complete or fail-safe escalate them without duplicating tickets. Use a lease/fencing strategy so stale workers cannot overwrite a newer completion.

### 13.4 L4 judgement and department routing

Provide the decision model with the authorized tenant's active department codes and descriptions, e.g.:

```json
[
  {"code": "HR", "description": "Leave, benefits and employee policies"},
  {"code": "IT", "description": "Software, hardware, VPN and access"},
  {"code": "PAYROLL", "description": "Salary and payslip enquiries"}
]
```

The same L4 call evaluates relevance, completeness, personal-record dependency, applicable contract clauses, and a department recommendation. The requested-subject clause checks coverage of the most specific subject even when the prompt is phrased as a general overview. A request about a set of items requires their names or descriptions. Counts and surrounding logistics alone leave that clause unmet. An inconclusive result on this supplementary clause leaves relevance and completeness to the existing checks. Gemini Decision 1 is a closed-choice model. Prepare static contract templates and L3 candidate clauses before the request.

```json
{
  "intent": "POLICY_LOOKUP",
  "scope": "GENERAL",
  "isRelevant": true,
  "isComplete": false,
  "requiresPersonalRecords": false,
  "clauseResults": [
    {"clause": "Explain training policy", "status": "NOT_MET"},
    {"clause": "Explain security policy", "status": "MET"}
  ],
  "department": "HR",
  "factualVerification": "NOT_EVALUATED"
}
```

This is an illustrative internal representation, not the provider's exact request/response format. L5 applies deterministic rules and generates readable reason messages. Model confidence thresholds must be calibrated against independently labelled data.

### 13.5 Decision precedence and L6 finalization

| Condition | Final action |
|---|---|
| Critical safety concern | ESCALATE with CRITICAL priority; configured safety destination |
| Judge unavailable or timeout | Fail-safe ESCALATE |
| Required personal evidence unavailable | ESCALATE |
| Incomplete or irrelevant answer, applicable contradiction or unresolved uncertainty | RETRY if permitted; otherwise ESCALATE |
| All applicable requirements met and evidence policy satisfied | RESOLVE |

Safety cannot be overridden by other scores. A missing mandatory clause cannot be compensated for by high relevance or clarity. Apply all relevant safeguards even on fast paths. The source assistant executes regeneration if instructed; KEEN only returns the decision and retry instructions.

| Verdict | L6 behavior |
|---|---|
| RESOLVE | Persist outcome and return verdict; no ticket |
| RETRY | Persist outcome and retry state; return corrective instruction; no ticket |
| ESCALATE | Persist outcome and create internal ticket in the proper authorized department |

Example conceptual pseudocode:

```ts
async function finalizeEvaluation(
  auth: AssistantAuthContext,
  result: EvaluationResult
) {
  requireScope(auth, "evaluation:create");

  return db.transaction(async (tx) => {
    await setTenantContext(tx, auth.tenantId);

    const interaction = await lockInteraction(
      tx, auth.tenantId, auth.assistantId, result.interactionId
    );

    const reservation = await lockOwnedEvaluationReservation(
      tx, auth, result.requestId
    );

    if (reservation.processingStatus === "COMPLETED") {
      return loadStoredResponse(tx, reservation.id);
    }

    assertValidReservationOwner(reservation, result);
    assertInteractionCanComplete(interaction, reservation);

    const finalDecision = enforceDecisionPolicy(result, interaction);
    const evaluation = await completeEvaluation(tx, auth, reservation, finalDecision);
    let ticket = null;

    if (evaluation.decision === "ESCALATE") {
      const department = await resolveDepartment(tx, auth.tenantId, evaluation);

      ticket = await createTicketIfAbsent(tx, {
        tenantId: auth.tenantId,
        interactionId: interaction.id,
        evaluationId: evaluation.id,
        departmentId: department.id,
        priority: evaluation.priority,
        createdByType: "SYSTEM"
      });

      await recordCreationEventIfNew(tx, ticket);
    }

    await updateInteractionState(tx, interaction, evaluation);
    await createEvaluationEvent(tx, evaluation);

    return {
      evaluationId: evaluation.id,
      interactionId: interaction.id,
      decision: evaluation.decision,
      reason: evaluation.reasonMessage,
      retryInstruction: evaluation.retryInstruction ?? null,
      ticketId: ticket?.id ?? null
    };
  });
}
```

This is architectural pseudocode, not a runnable repository implementation. The transaction must also support atomic idempotency checks, valid state transitions and safe concurrency. All live ticket creation is internal to this authorized workflow. The assistant cannot create arbitrary tickets through a public ticket endpoint.

### 13.6 Ticket routing fallbacks

- Normal escalation: validate the L4 department recommendation against the tenant's active departments.
- Invalid or unavailable department: route to the configured default support destination.
- Critical safety concern: use the configured safety destination without waiting for another model call.
- Judge outage: use safe, predefined routing when no reliable recommendation exists.
- Cross-tenant department: reject the recommendation and use only an authorized tenant-local fallback.

There is no separate ticket-routing LLM or external ticket dispatch queue in the current scope. An internal ticket is a PostgreSQL record. If external notification or ticketing integration is added later, implement a separate durable delivery mechanism then.

For imminent danger, an internal ticket alone is insufficient as a response mechanism; define appropriate tenant human-response and immediate support procedures. Critical data must remain access restricted.

### 13.7 API response examples

Resolve:

```json
{
  "interactionId": "INT-1001",
  "evaluationId": "EVAL-1001",
  "decision": "resolve",
  "reasonCodes": ["REQUIREMENTS_MET"],
  "factualVerification": "NOT_EVALUATED",
  "ticketId": null
}
```

Retry:

```json
{
  "interactionId": "INT-1002",
  "evaluationId": "EVAL-1002",
  "decision": "retry",
  "reasonCodes": ["INCOMPLETE_ANSWER"],
  "missingClauses": ["Training policy"],
  "retryInstruction": "Address the training policy as well as the security policy.",
  "remainingRetries": 1,
  "ticketId": null
}
```

Escalate:

```json
{
  "interactionId": "INT-1003",
  "evaluationId": "EVAL-1003",
  "decision": "escalate",
  "reasonCodes": ["PERSONAL_DATA_UNAVAILABLE"],
  "priority": "NORMAL",
  "ticketId": "TICKET-1042",
  "ticketNumber": "KEEN-1042",
  "department": "HR",
  "ticketStatus": "OPEN"
}
```

Use one canonical response schema and casing convention in the actual API. These examples use lowercase public verdicts and uppercase database enums. Return a ticket reference only after successful commit. Do not expose internal probabilities, sensitive traces or unauthorized personal information through assistant-facing responses.

---

## 14. Database isolation and authorization enforcement

Tenant isolation requires all three of the following:

1. Authentication: establish the tenant and actor from validated credentials.
2. Application authorization: check roles, API scopes, resource ownership and department grants.
3. Database isolation: tenant-scoped foreign keys and Row-Level Security (RLS).

### 14.1 Composite foreign keys

A normal foreign key on `department_id` alone would permit accidental association with a department from another tenant. Prevent this at the database level:

```sql
ALTER TABLE departments
ADD CONSTRAINT uq_department_tenant_id
UNIQUE (tenant_id, id);

ALTER TABLE tickets
ADD CONSTRAINT fk_ticket_department
FOREIGN KEY (tenant_id, department_id)
REFERENCES departments (tenant_id, id);
```

Apply tenant-scoped foreign keys to all relevant relationships. Where entities must share an assistant or logical interaction in addition to a tenant, enforce that relationship as well. Examples include credential-to-assistant, session-to-assistant, evaluation-to-interaction, ticket-to-triggering evaluation, and session-to-admin-membership ownership.

### 14.2 PostgreSQL Row-Level Security

Representative tenant isolation policy:

```sql
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tickets FORCE ROW LEVEL SECURITY;

CREATE POLICY tickets_tenant_isolation
ON tickets
USING (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
)
WITH CHECK (
    tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
);
```

Set authenticated tenant context inside the database transaction, using a bound parameter:

```sql
SELECT set_config('app.tenant_id', $1, true);
```

The setting is transaction-local, preventing tenant context from remaining on a reused pooled connection after transaction completion. Every tenant-scoped operation must execute on the connection with the correct transaction context.

Apply equivalent tenant policies to tenant-owned tables. The application role must not be a superuser or have `BYPASSRLS`. Use a separate migration role. Global identity and pre-authentication lookups need narrow, separately designed access paths. RLS is defense in depth; it does not replace application authorization or SQL injection protection.

The sample policy protects tenant boundaries only. It must be paired with department-scoped access checks. If additional RLS policies are implemented for department access, combine them carefully so permissive policies do not unintentionally broaden access.

### 14.3 Department-level access

An IT administrator must not be able to retrieve an HR ticket by changing its UUID in a URL, even when both belong to the same tenant.

```ts
async function getTicket(auth: AdminAuthContext, ticketId: string) {
  const ticket = await ticketRepository.findAuthorized({
    tenantId: auth.tenantId,
    membershipId: auth.membershipId,
    ticketId
  });

  if (!ticket) {
    throw new NotFoundError("Ticket not found");
  }

  return ticket;
}
```

Authenticate the active membership for every ticket request. Tenant administrators may read tickets in their own organization. Department administrators need an active department grant to read a ticket and a MANAGE grant to change it. Apply the same scope to ticket history and ticket analytics. The general interaction endpoint applies its own content authorization.

Use explicit VIEW and MANAGE grants. Privileged reassignment must validate both the source and destination policy. Admins cannot grant themselves additional access; changes to membership and grants require authorized administrative actions and audit logging.

### 14.4 Credential and permission revocation

- Disable or revoke administrator sessions when membership/account access is withdrawn.
- Revoke or rotate assistant credentials independently of human accounts.
- Enforce tenant suspension for new operations and define controlled handling of already accepted requests.
- Use bounded, invalidatable cache entries for permission/configuration reads if caching is enabled.
- Never pass API secrets, raw authentication tokens or administrator privileges to L4.

---

## 15. Ticket lifecycle and administrator workflows

```mermaid
stateDiagram-v2
    [*] --> OPEN: L6 escalation
    OPEN --> IN_PROGRESS: Admin starts work
    IN_PROGRESS --> RESOLVED: Resolution notes required
    RESOLVED --> CLOSED: Authorized close
    RESOLVED --> IN_PROGRESS: Authorized reopen with reason
    CLOSED --> OPEN: Authorized reopen with reason
```

| Action | Required authorization / validation |
|---|---|
| Create | Internal L6 action after authorized live escalation |
| View | Active tenant membership + department VIEW or MANAGE |
| Assign | MANAGE permission; assignee authorized for department |
| Add notes | MANAGE permission |
| Resolve | MANAGE permission + nonempty resolution notes + valid transition |
| Close | MANAGE permission + resolved state + required notes present |
| Reopen | MANAGE permission + recorded reason |
| Reassign department | Explicit reassignment permission; valid destination and sensitivity policy |
| Delete | No normal ticket delete API; controlled retention procedures only |

Reassignment must clear the current assignee if they lack access to the destination department. Record all changes in `ticket_events`. Preserve historical actor identity when an administrator later loses access.

### 15.1 Optimistic concurrency

Use `tickets.version` to prevent two administrators overwriting each other's changes. Require the expected version in mutation requests or an equivalent `If-Match` header. Increment the version transactionally and return a conflict when the version no longer matches.

```sql
UPDATE tickets
SET status = $1,
    version = version + 1,
    updated_at = now()
WHERE tenant_id = $2
  AND id = $3
  AND version = $4;
```

This is a simplified SQL example; the actual mutation must additionally enforce current department authorization, valid status transitions, and resolution notes. Append the audit event in the same transaction.

### 15.2 Employee communication

There is no employee login or employee-facing portal. HR/IT administrators resolve issues using their authorized enterprise processes and close tickets with notes. If a future integration requires automatic delivery of the resolution to the employee via NOVA, implement an explicit authenticated callback or source-system notification mechanism separately. It is not part of the current scope.

---

## 16. API design

### 16.1 Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/auth/login` | Administrator login |
| POST | `/api/v1/auth/refresh` | Rotate refresh session and obtain new access token |
| POST | `/api/v1/auth/logout` | Revoke session |
| GET | `/api/v1/auth/me` | Current identity, membership and permitted departments |
| POST | `/api/v1/auth/switch-tenant` | Switch only to an authorized active tenant |

Local authentication also requires a secure activation/reset flow if administrators are invited or manage their passwords themselves. An enterprise identity provider may supply those flows instead.

### 16.2 Tenant and administrator management

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/tenants` | Platform tenant onboarding |
| GET | `/api/v1/tenants` | List authorized tenant workspaces |
| PATCH | `/api/v1/tenants/:id` | Authorized configuration changes |
| GET | `/api/v1/admins` | List administrators within authorized tenant |
| POST | `/api/v1/admins` | Provision/invite administrator |
| PATCH | `/api/v1/admins/:id` | Modify allowed membership settings |
| GET | `/api/v1/departments` | List authorized departments |
| POST | `/api/v1/departments` | Create department |
| PATCH | `/api/v1/departments/:id` | Update department routing/configuration |
| PUT | `/api/v1/admins/:id/department-grants` | Replace authorized department grants |

### 16.3 Assistant integrations

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/assistants` | List tenant assistants |
| POST | `/api/v1/assistants` | Register assistant |
| PATCH | `/api/v1/assistants/:id` | Update assistant status/details |
| POST | `/api/v1/assistants/:id/credentials` | Issue a new scoped credential |
| GET | `/api/v1/assistants/:id/credentials` | List credential metadata, never secrets |
| POST | `/api/v1/credentials/:id/revoke` | Revoke credential |

### 16.4 Evaluation

| Method | Endpoint | Authentication / purpose |
|---|---|---|
| POST | `/api/v1/evaluate` | Assistant credential with evaluation:create |
| GET | `/api/v1/evaluations/:id` | Scoped admin or originating assistant with explicit read scope |
| GET | `/api/v1/interactions` | Authorized administrator; filter confidential data |
| GET | `/api/v1/interactions/:id` | Authorized administrator with applicable content permissions |
| POST | `/api/v1/playground/evaluate` | Authorized administrator; simulation only by default |

Playground and corpus replay must not generate real tickets or mutate live retry state. Persisted simulation records, if required, should be modeled separately or flagged with a distinct actor/mode and excluded from production metrics.

### 16.5 Tickets

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/v1/tickets` | Paginated list of authorized tickets |
| GET | `/api/v1/tickets/:id` | Authorized ticket detail |
| PATCH | `/api/v1/tickets/:id/assignment` | Assign/reassign under policy |
| PATCH | `/api/v1/tickets/:id/status` | Valid authorized status transition |
| POST | `/api/v1/tickets/:id/notes` | Append note |
| POST | `/api/v1/tickets/:id/resolve` | Resolve with mandatory notes |
| POST | `/api/v1/tickets/:id/close` | Close a resolved ticket |
| POST | `/api/v1/tickets/:id/reopen` | Reopen with reason |
| GET | `/api/v1/tickets/:id/events` | Ticket audit history |

There is deliberately no public `POST /api/v1/tickets`. Generic status updates must not bypass validation enforced by the dedicated resolve, close or reopen operations.

### 16.6 Analytics

| Method | Endpoint |
|---|---|
| GET | `/api/v1/analytics/overview` |
| GET | `/api/v1/analytics/decisions` |
| GET | `/api/v1/analytics/latency` |
| GET | `/api/v1/analytics/failure-reasons` |
| GET | `/api/v1/analytics/repeated-questions` |
| GET | `/api/v1/analytics/department-tickets` |

All analytics endpoints require authenticated scope, tenant-aware filtering and appropriate department restrictions. Limit access to raw sensitive questions even when aggregate metrics are available. Use pagination and bounded date ranges.

The operational console shares an inclusive UTC date range, assistant and department between the organization overview and assurance endpoints. The overview adds daily recorded-evaluation and technical-failure counts alongside business decision counts. The series contains days with recorded evaluations. These counters do not include requests that never produced a completed evaluation record. Department escalation groups include the department identifier for scoped navigation. Assurance accepts optional assistant and department filters within the active organization administrator scope, with separate reporting for priced KEEN usage and external subtotals.

---

## 17. Frontend architecture

React + TypeScript, Tailwind CSS, shadcn/ui, TanStack Query, and Recharts are sufficient. Reuse the same ticket components across HR, IT and future departments. The backend, not the frontend, enforces access control.

### 17.1 Workspace types

| Workspace | Features |
|---|---|
| Platform Admin | Tenant onboarding, platform health, aggregate usage, security auditing |
| Tenant Admin | Tenant settings, departments, admin management, assistant credentials, permitted evaluation metrics, playground |
| HR Admin | HR tickets, assignments, investigation, notes, resolution, ticket history and HR metrics |
| IT Admin | IT tickets, assignments, investigation, notes, resolution, ticket history and IT metrics |
| Other Department Admin | Same reusable ticket workspace filtered by authorized department |

No employee-facing login, signup or ticket page is required.

### 17.2 Suggested routes

```text
/login
/platform/tenants
/app/dashboard
/app/assistants
/app/departments
/app/administrators
/app/interactions
/app/playground
/app/analytics
/app/settings
/app/departments/:departmentId/tickets
/app/departments/:departmentId/tickets/:ticketId
```

An administrator with multiple department grants can switch between authorized workspaces. Changing route parameters must never expand access.

### 17.3 Department ticket dashboard

Display counts for open, in-progress, resolved, closed and critical tickets; provide filters by status, priority, date and assignment. Show ticket identifier, concise title, status, priority and age. Restrict sensitive snippets in list views.

The ticket detail page should contain:

- Ticket number, department, priority, current status and assigned administrator.
- Original question, assistant response, escalation reason and failed contract clauses, where authorized.
- Source assistant and external requester reference, where appropriate.
- Resolution notes, status transitions, assignment/reassignment controls and complete audit history.
- Required notes validation before resolution, and version-conflict handling for concurrent edits.

### 17.4 Evaluation playground and analytics

The playground demonstrates L0–L6 traces, contract results and the verdict with optional evidence, without creating live tickets. Analytics displays decision distribution, response latency, retry recovery, failure patterns, model usage and potential knowledge gaps. Report L7 processing lag separately from evaluation latency.

Repeated-question patterns are useful signals for investigation, not proof of dissatisfaction. Answer variation may arise from changing policies, personal contexts or harmless wording differences. Do not present resolution rate as measured accuracy, or unsupported potential gaps as confirmed missing documents.

---

## 18. Indexes and performance

### 18.1 Recommended indexes

| Table | Index / constraint |
|---|---|
| admin_users | Unique normalized email |
| admin_memberships | Unique `(tenant_id, admin_user_id)` |
| department_grants | Primary key `(tenant_id, membership_id, department_id)` |
| departments | Unique `(tenant_id, code)`; partial unique default/safety destination indexes |
| assistants | Unique `(tenant_id, code)` |
| assistant_credentials | Unique `key_prefix`; tenant/assistant ownership lookup |
| admin_sessions | Unique `refresh_token_hash`; active sessions by admin |
| conversation_sessions | Unique `(tenant_id, assistant_id, external_session_id)` |
| interactions | `(tenant_id, session_id, created_at)` |
| interactions | `(tenant_id, question_hash, created_at)` for L7 |
| evaluations | Unique `(tenant_id, assistant_id, request_id)` |
| evaluations | Unique `(tenant_id, interaction_id, attempt_number)` |
| evaluations | `(tenant_id, created_at)`; pending lease recovery index |
| tickets | Unique `(tenant_id, interaction_id)` and `(tenant_id, ticket_number)` |
| tickets | `(tenant_id, department_id, status, created_at)` |
| tickets | `(tenant_id, assigned_to_membership_id, status)` |
| ticket_events | `(tenant_id, ticket_id, created_at)` |
| evaluation_events | Pending/expired work by availability/lease time |
| security_audit_events | `(tenant_id, created_at)` |

Composite uniqueness and foreign-key support indexes are additional where required. Avoid duplicate indexes on columns already covered by unique constraints. Validate query plans with actual tenant traffic before adding more indexes.

### 18.2 Latency and throughput

Target: P95 below one second for the normal evaluation path under a defined concurrent load, subject to measured performance. This excludes original assistant generation, a subsequent regeneration attempt, and L7 processing. The original problem statement specifies single-digit-second median latency; the sub-second P95 goal is a stricter proposed engineering target, not an achieved result.

- Compile LangGraph once; avoid CPU-heavy synchronous work in the Node.js event loop.
- Keep L3 entirely in memory and L7 outside the response path.
- Use short database transactions and connection pooling; never wait for model calls inside a transaction.
- Keep HTTP/model connections warm and use a single Decision 1 evaluation call where feasible.
- Use request-level deadlines and reserve time for L6 durable persistence.
- Scale stateless API replicas horizontally, with bounded per-tenant and global concurrency.
- Govern model RPM/TPM quotas and use separate live and replay concurrency pools.
- Maintain bounded queues and overload/backpressure policies.
- Keep model/provider errors from silently dropping accepted evaluations; fail-safe escalate where durable storage is available.

Monitor P50/P95/P99 latency, throughput, database pool saturation, provider throttling, timeout-driven escalations, false resolutions, and tenant fairness. A low latency figure achieved through excessive timeout escalation is not success.

### 18.3 Redis responsibilities

| Operation | Redis needed? |
|---|---|
| Administrator identities and sessions | No; PostgreSQL / identity provider |
| Assistant credentials | No |
| L3 enrichment | No |
| Evaluation persistence | No |
| Internal ticket creation | No |
| Resolution notes and ticket audit history | No |
| Durable L7 events | No; PostgreSQL |
| Distributed tenant rate limiting | Recommended for multiple replicas |
| Distributed model concurrency governor | Recommended for multiple replicas |
| Tenant configuration caching | Optional, with safe invalidation |
| Analytics event notification | Optional |

Redis is an infrastructure optimization, not the source of truth for business data. No internal ticket Redis queue is required. If Redis is unavailable, apply the agreed rate-limiting/failure policy rather than silently disabling security limits.

### 18.4 Consistency and idempotency

Identical request IDs with identical payloads return the stored committed response. The same ID with a different payload is a conflict. Server-owned retry lineage and uniqueness constraints prevent duplicate tickets and repeated attempts.

Deterministic L5/L6 rules ensure consistent decisions for identical judgement inputs and policy state. Model outputs can still vary across distinct requests. KEEN cannot guarantee that the source assistant generates identical wording for the same general question. Exact evaluation caching across different requests is an optional future optimization, not a required part of L3 or this baseline.

---

## 19. Security and reliability checklist

- [ ] Tenant identity derived from authenticated credentials, never arbitrary payload fields.
- [ ] Separate human administrator and assistant machine-to-machine authentication.
- [ ] No public employee signup or employee login.
- [ ] Passwords hashed using Argon2id if local authentication is used; strong high-entropy assistant secrets hashed securely.
- [ ] JWT signature, issuer, audience, expiration, session and membership validation.
- [ ] Short-lived access tokens, refresh-token rotation, secure cookies and CSRF protection where applicable.
- [ ] Session revocation, API credential rotation, account deactivation and tenant suspension supported.
- [ ] MFA / managed SSO considered for production administrators.
- [ ] Active tenant, assistant, membership and department grants verified.
- [ ] Tenant-scoped composite foreign keys and PostgreSQL RLS enforced.
- [ ] Department-level authorization on every ticket and related data endpoint.
- [ ] Sensitive HR and safety tickets restricted to explicitly authorized personnel.
- [ ] Model inputs treated as untrusted data; strict structured output validation and prompt-injection testing.
- [ ] Model cannot choose tenant identity, change privileges, directly execute SQL or create arbitrary tickets.
- [ ] Personal data verified only against authorized, relevant and current evidence.
- [ ] Server-enforced retry limits, request idempotency and durable attempt recovery.
- [ ] L6 ticket creation and evaluation/event persistence committed transactionally.
- [ ] Resolution notes required and ticket actions recorded in append-only history.
- [ ] Concurrent ticket updates protected with version checks.
- [ ] Credentials, employee details and confidential source data excluded from unnecessary logs.
- [ ] HTTPS, encrypted storage, secret management and tenant-appropriate data retention.
- [ ] Accepted interrupted evaluations recoverable using leases and idempotent finalization.
- [ ] Playground and corpus replay cannot create live tickets or distort live analytics.
- [ ] Safety escalation destinations configured, tested and actively monitored.
- [ ] L7 worker failure does not change live verdicts; durable events remain recoverable.
- [ ] Explicit handling of database failure; never report a ticket as created unless committed.
- [ ] Backup/restore, access auditing and deletion/retention policies tested before production.

Absolute zero-loss guarantees cannot be inferred solely from the design. PostgreSQL availability, durability, recovery and upstream retry behavior must be verified. If durable storage is unavailable, return a truthful service failure or use a separately agreed durable fallback instead of claiming successful escalation.

---

## 20. Testing and acceptance criteria

Retain standalone `eval.ts` tests for each layer, add graph integration tests, and replay a representative independently labelled corpus. Existing historical decisions are not automatically human ground truth.

| Scenario | Expected result |
|---|---|
| Invalid/revoked assistant credential | Request rejected; no evaluation or ticket created |
| Assistant supplies another tenant's ID | Rejected or ignored in favor of authenticated context; no cross-tenant access |
| Retry references another tenant/assistant's interaction | Denied |
| Harmful question followed by literal non-answer | Critical escalation, not normal fast-path retry |
| Greeting combined with substantive question | Continue to full evaluation |
| Personal question with missing authorized evidence | Escalation |
| Training and security question answered only with security | Missing training clause; retry if permitted |
| General question with optional evidence absent | Intent-fit outcome; factual verification remains unverified |
| Changed policy answer | Not rejected merely because historical answers differ |
| Successful evaluation | No ticket |
| Retryable evaluation | No ticket; corrective instructions returned |
| Retry budget exhausted | Exactly one escalation ticket |
| Duplicate concurrent escalation requests | One durable ticket; consistent response |
| Invalid model-recommended department | Tenant-local fallback department |
| Model unavailable | Fail-safe escalation, if durable persistence available |
| Crash after reservation | Recovery completes or safely escalates without duplicate ticket |
| IT admin requests HR ticket | Access denied or non-disclosing not-found response |
| HR admin accesses another tenant's HR ticket | Denied |
| VIEW-only admin attempts ticket resolution | Denied |
| Resolve without notes | Rejected |
| Simultaneous administrator edits | Stale update conflicts; no lost updates |
| L7 processing fails | HTTP response unaffected after commit; event retried |
| Playground escalates | Simulated verdict only; no production ticket |
| Heavy replay workload from one tenant | Other tenants' live evaluation capacity protected |

Track seeded safety recall, intent coverage, human agreement, false resolution rate, retry recovery, routing accuracy, tenant isolation, duplicate ticket count, outage recovery, model cost and latency under realistic load. Human accuracy thresholds and model calibration must be established with independently labelled data.

---

## 21. Technology stack and implementation order

| Component | Selection |
|---|---|
| Backend | Node.js + TypeScript |
| API framework | Existing Express or Fastify implementation |
| Orchestration | LangGraph.js StateGraph |
| Database | PostgreSQL |
| ORM/migrations | Existing ORM or Drizzle ORM |
| Administrator authentication | JWT + secure refresh sessions, or managed OIDC |
| Password hashing | Argon2id for local auth |
| Assistant authentication | Scoped, revocable API credentials |
| Authorization | RBAC + explicit department grants |
| Database isolation | PostgreSQL RLS + tenant-scoped composite FKs |
| Validation | Zod or existing validation library |
| Decision model | Gemini Decision 1, subject to benchmark and integration validation |
| Distributed rate limits/governor | Redis |
| Async L7 processing | PostgreSQL-backed event worker |
| Frontend | React + TypeScript |
| Styling/UI | Tailwind CSS + shadcn/ui |
| Data fetching/charts | TanStack Query + Recharts |
| Testing | Vitest + existing layer harness + k6 |
| Monitoring | OpenTelemetry / existing monitoring infrastructure |
| Deployment | Existing Azure Container Apps infrastructure, if retained |
| Vector search | On hold |
| Knowledge-base dependency | None |

### 21.1 Suggested implementation phases

1. Inspect and reconcile existing migrations and table definitions against this proposed schema; reuse compatible entities.
2. Implement tenant onboarding, secure administrator provisioning, membership/grants, assistant credentials and RLS policies.
3. Refine L0–L5, remove all L3 database/Redis access, validate model outputs and enforce safety/personal-record rules.
4. Implement idempotent evaluation reservation and L6 transactional finalization, ticket creation, audit history and recovery.
5. Move L7 outside the synchronous StateGraph and implement reliable event processing.
6. Build admin authentication, tenant administration and reusable department ticket workspaces.
7. Implement playground, scoped analytics and corpus replay without live side effects.
8. Run integration, isolation, security, fault-recovery, accuracy and load tests before deployment.

### 21.2 Final architecture summary

**One shared backend, one PostgreSQL database, one evaluation graph (L0–L6), one internal department-based ticket system, and one independent asynchronous analytics worker (L7).**

Only L6 creates internal tickets, and only when the final decision is ESCALATE. Ticket creation uses authenticated tenant and assistant context, validated department routing, a transaction and idempotency constraints. Employees do not log in to KEEN. Administrators resolve tickets through department-scoped workspaces and record resolution notes. L3 stays stateless and knowledge-base independent.

Phase 21 uses separate authorization checks for queue visibility and investigation content. An organization administrator can track each tenant escalation by number, assigned department, priority, status and assignment state. A protected ticket opens a restricted summary. The assigned department's authorized administrators can investigate the ticket, and a manager can choose an active eligible assignee. This behavior uses the existing ticket and audit records. See the [Phase 21 reliability report](PHASE_21_RELIABILITY.md).

Department administrators can issue a one-time staff activation for a department they manage. A staff account has one department grant. Ticket detail, history and updates also require the ticket's current assignee to match the staff membership. Staff can resolve an open or in-progress assignment with resolution notes. The status, note, resolver, timestamp and audit event commit together. The organization and department ticket views read the resulting status from PostgreSQL.

Phase 22 assesses intent clarity, information scope, response adequacy and human intervention independently. L5 asks for focused clarification when material ambiguity remains. L6 validates mandatory routing and returns an explicit unresolved outcome if ordinary retries run out. Historical context reaches inference only through bounded contextual selection and guardrail screening. See the [Phase 22 decision policy](PHASE_22_INTENT.md).

### 21.3 Open implementation decisions and limitations

This document consolidates the proposed design agreed in the discussion. It is not an inspection of the existing source repository or an executable migration, and it does not report measured performance.

- Confirm whether local administrator authentication or an existing enterprise identity provider will be used. Invitation/reset token implementation and MFA depend on that choice.
- Finalize the exact role/grant policy, especially for sensitive safety tickets and privileged reassignment.
- Define the authoritative provenance, subject and freshness requirements for optional personal evidence.
- Finalize the processing lease/fencing and crash-recovery protocol for accepted evaluation attempts.
- Confirm the public API idempotency behavior for in-flight requests and the source assistant's retry integration.
- Decide whether simulation/replay results need persistent storage; if so, add explicit actor/mode constraints and appropriate replay metadata.
- Verify Gemini Decision 1 integration, data processing terms, evaluation quality, quotas and latency using the actual corpus and deployment environment.
- Validate tenant quotas, database pool sizes, retention policy and the proposed sub-second latency target through load tests.
- Define the operational human-response procedure for critical safety tickets, and how departments contact source-system requesters without employee accounts.

The 15-table baseline and the listed constraints provide the starting point. Additional schema fields or optional tables should only be introduced when required by one of these implementation decisions or a measured need.

## Phase 21 semantic pipeline

Authenticated evaluations screen input before routine resolution or inference. The normal path uses Gemini 3.1 Flash-Lite for question-only intent extraction and Gemini Decision 1 for batched applicability and satisfaction judgments. Retry reservations can reuse validated intent. Every terminal graph path runs L5 before transactional finalization. See the [implementation and verification report](PHASE_21_RELIABILITY.md#semantic-engine-verification).

## Decision review and observability update

L3 and L4 provider failures produce an inconclusive escalation. L6 blocks delivery and creates the production ticket transactionally. Tenant administrators have read-only investigation access within their tenant, including escalated interactions. Playground evaluation uses administrator authentication and optionally applies a selected assistant policy. A tenant-scoped audit event records the decision, model call count and latency for simulation reporting. Production inference totals are computed from completed evaluation records.

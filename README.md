# KEEN

KEEN evaluates supplied assistant answers against user intent and returns RESOLVE, RETRY or ESCALATE. Human access is for authorized administrators and department support staff. Escalation creates an internal department ticket. Employees using the external assistant do not need KEEN accounts.

See [architecture](docs/KEEN_System_Design_and_Data_Model.md), [progress](docs/IMPLEMENTATION_PROGRESS.md), [readiness audit](docs/PRODUCTION_READINESS.md) and [deployment guide](docs/DEPLOYMENT.md).

Phase 20 adds pre-judge guardrails, answer delivery controls, versioned quality and evidence assessments, operator timings and model cost estimates. Integrations must enforce `deliveryAction` before displaying replies. Organization administrators can review persisted observations in Answer Quality, Performance, Cost Intelligence and Interaction Explorer. See the [Phase 20 report](docs/PHASE_20_ASSURANCE.md) and [API integration guide](docs/API_INTEGRATION.md).

Phase 21 strengthens decision precedence and guided retries, adds structured request errors, and makes protected Safety escalations visible as ticket summaries to organization administrators. Authorized department administrators open the investigation and choose an eligible assignee. See the [Phase 21 report](docs/PHASE_21_RELIABILITY.md).

Department administrators use **[Department name] staff** to issue a one-time activation token. Staff set their password, sign in, and work from **My tickets**. Only assigned tickets appear there. **Resolve ticket** requires investigation and resolution notes. Migration `0014_department_staff` adds this workflow to the existing account schema.

Phase 22 separates ambiguity, personal-record access and human routing. It also distinguishes replay timing from a new evaluation and keeps historical context out of unrelated decisions. The [Phase 22 report](docs/PHASE_22_INTENT.md) includes the baseline, refined benchmarks, and verification limits.

The KEEN console opens in a dark theme on new browsers and preserves existing theme choices. The organization overview shows recorded performance, cost, quality and security metrics under a shared UTC reporting window. Performance keeps operator-level filters, and the login globe and pipeline explorer remain available. See the [product review and demo guide](FINAL_REVIEW_REPORT.md).

[Phase 18 corrections](docs/PHASE_18_REPORT.md) retain Aurora while fixing audit search/layout, duplicate navigation, lifecycle button contrast, distinct theme preferences and sharper adaptive 3D rendering. Optional evidence and server-side integration examples are documented below.

## Repository

- backend/src: Express API, authentication, Drizzle database, independently testable evaluation layers, LangGraph pipeline and worker.
- backend/drizzle: preserved migration history and metadata.
- backend/fixtures: evaluation smoke corpus (automated labels).
- frontend/src: React/Vite console, reusable department operations, analytics, interaction exploration, playground and administration.
- docs: architecture, verification and operations.
- .github/workflows/ci.yml: build and isolated PostgreSQL verification.

One npm workspace lockfile at the root governs both applications. Node.js 22 is the container and CI runtime. Install with `npm ci` from the root.

## Configuration and development

Copy backend/.env.example to backend/.env and frontend/.env.example to frontend/.env. Preserve unique operator-managed passwords. Generate a random SESSION_SIGNING_KEY of at least 32 bytes. Backend secrets must never use a VITE_ prefix. Frontend VITE_API_BASE_URL is public, bundled configuration; leave it empty for the development proxy. API_PROXY_TARGET is the local proxy target. APP_ORIGIN must exactly match the frontend origin. Production requires same-site HTTPS origins for the Strict refresh cookie.

Start PostgreSQL with `docker compose --env-file backend/.env up -d postgres`, then:

```sh
npm run build --workspace @keen/backend
npm run db:migrate
```

Provision separate LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS database roles for API and worker. Grant only keen_app to the API login and keen_worker to the worker login. Set DATABASE_URL and WORKER_DATABASE_URL accordingly. The migration owner must remain separate. Set optional REDIS_URL to enable shared conversation caching. PostgreSQL provides bounded history when Redis is disabled or unavailable.

```sh
npm run db:seed
npm run db:provision -- platform admin@example.com "Platform Administrator"
npm run dev:backend
npm run dev:frontend
npm run worker
```

Seed requires NODE_ENV=development and creates two isolated tenant/department configurations. Bootstrap prints a one-use activation token. Deliver it privately and paste the full 43-character token into `/activate`. The form ignores surrounding whitespace. No public signup exists. Use the provisioning CLI reset or disable commands for operator recovery.

## Assistant integration

A tenant administrator registers an assistant and creates a credential in Settings. Send it as `Authorization: Bearer <key>` to POST /api/v1/evaluate with `requestId`, the chatbot's `externalSessionId`, `question` and `answer`. Use `evaluation:create` scope. Result retrieval additionally requires `evaluation:read`. Reuse `requestId` with the identical payload for idempotency. Optional `externalUserId` scopes session IDs that are only unique per user. [Conversation integration](docs/API_INTEGRATION.md)

Issuing or rotating an assistant credential opens a dialog with the full API key. Copy it before closing the dialog. The credentials table displays the key prefix.

Optional `sourceEvidence: [{ sourceId?, title?, content }]` is supported, along with the legacy `sourceContext` format. Evidence is untrusted and cannot authorize personal-record access. See [request, evidence and retry contracts](docs/API_INTEGRATION.md); the Integration Guide generates evidence-enabled server-side examples from one payload, and live OpenAPI is available at `/api/v1/openapi.json`.

The browser keeps access tokens in memory. Each signed-in tab stores a non-secret session selector in sessionStorage and selects its own HttpOnly refresh cookie. CORS allows the configured origin and authentication mutations require a trusted Origin header. Existing browser sessions created before this change need a new sign-in.

A tenant administrator creates or edits departments under **Departments**. Under **Administrators**, select a department role, enter the invitee’s name and email, and privately share the one-time activation token. The invitee creates their own password on the activation page. Tenant administrators can view department ticket aggregates across the organization and review non-confidential tickets. Ticket updates and resolution with notes require a department administrator with an active MANAGE grant under the current schema.

## Architecture

L0 authenticates and reserves attempts; L1 checks safety before L2 fast paths; L3 enriches context entirely in memory; L4 calls Gemini Decision 1 once for normal quality evaluation; deterministic L5 applies mandatory requirements. L6 transactionally persists results, internal escalation tickets and durable events. L7 consumes events in a separate process. No embeddings, vector database, external ticket dispatch or answer regeneration is used.

Apply forward migrations through 0015 before starting this API and worker. Every retained RETRY response includes `reframedQuestion`. The external assistant uses it to generate a new answer and submits it against the immutable original question and session. See the [conversation architecture and verification report](docs/CONVERSATION_EVALUATION.md) and [server-side retry examples](docs/API_INTEGRATION.md#guided-retry).

## Verification

```sh
npm run typecheck
npm test
npm run build
npm run db:check
npm run test:e2e
npm run audit:production
```

Set KEEN_TEST_MIGRATION_URL, KEEN_TEST_DATABASE_URL and KEEN_TEST_WORKER_URL to the same isolated migrated test database. Without them the database suites skip. Set KEEN_TEST_BROWSER_PATH to Chrome/Chromium for browser tests. Never point tests at production. Per-layer harnesses remain available through `npm run eval:layer0 --workspace @keen/backend` (similarly layer1, layer2, layer3 and eval:judge).

## Demo

Onboard a tenant with a platform administrator; activate its tenant administrator, register an assistant, grant HR/IT administrators their departments, then issue an API key. Explore Overview and pipeline nodes; submit a partial compound answer in the simulation playground. Submit a personal-record request through the assistant integration, inspect the resulting HR ticket, assign it, begin investigation, enter resolution notes, resolve and close. Run L7 and refresh analytics. Switch to a separately authorized tenant to demonstrate isolation. Simulation/replay never create production tickets. Closing a ticket does not change the automated evaluation verdict or notify employees.

## Limits

Release remains blocked as detailed in the readiness audit. Live Gemini has been checked on a small synthetic conversation corpus. The local concurrent HTTP burst missed the two-second p95 target. Production accuracy, sustained throughput, the complete responsive matrix, deployment containers and backup restoration still require verification. Corpus replay is bounded synchronous simulation. Durable run history and cancellation remain unavailable. Resolution is a business outcome and can include clarification or policy acceptance. [Measured results](docs/CONVERSATION_EVALUATION.md)

## Phase 12 intelligence interface

The administrator console now includes a platform command center, organization grid/table directory, guided atomic onboarding, aggregate platform analytics, system-health inspection, safe audit timeline and integration guide. Login has an independently lazy-loaded Three.js intelligence globe with reduced-motion and SVG fallback. Evaluation and ticket inspection share expandable contract outcomes and a recorded latency waterfall. The shared department module and tenant dashboard include UTC activity calendars.

Apply the new aggregate forward migration with `npm run db:migrate`. Detailed feature and verification status is in [frontend acceptance](docs/FRONTEND_ACCEPTANCE.md); Phase 12 acceptance is not yet complete. Screenshots in `.keen-local/phase12-screenshots` use isolated persisted synthetic fixtures. `npm run test:visual --workspace @keen/frontend` requires the explicit isolated-test settings documented in that acceptance guide and refuses production mode.

## Phase 21 semantic pipeline

Authenticated evaluations screen input before routine resolution or inference. The normal path uses Gemini 3.1 Flash-Lite for question-only intent extraction and Gemini Decision 1 for batched applicability and satisfaction judgments. Retry reservations can reuse validated intent. Every terminal graph path runs L5 before transactional finalization. See the [implementation and verification report](docs/PHASE_21_RELIABILITY.md#semantic-engine-verification).

## Decision review and observability update

The tenant console includes operator latency, token usage, quality distributions, security interventions and tagged Playground counts. Open Performance to inspect recorded spans or select a group in the 3D operator view. Tenant administrators can open a ticket and follow its complete interaction. See [the integration guide](docs/API_INTEGRATION.md) for the chatbot request contract.

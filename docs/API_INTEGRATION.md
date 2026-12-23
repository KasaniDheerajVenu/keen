# Assistant evaluation integration

## Phase 20 delivery contract

POST `/api/v1/evaluate` from the assistant backend. Use an authenticated machine credential. New integrations send `requestId`, `sessionId`, `question` and `answer`. The existing session and requester aliases remain accepted, with matching values required when both forms are present.

```js
const payload = {
  requestId: attemptId,
  sessionId: chat.id,
  question: originalQuestion,
  answer: generatedAnswer,
  ...(priorAttempt && { interactionId: priorAttempt.interactionId }),
  agentId: 'policy-assistant',
  requester: { userId: authenticatedEmployee.externalId },
  sourceEvidence: [{ sourceId: 'POLICY-001', content: 'Annual refresher training is required.' }],
  externalTelemetry: {
    traceId: trace.id,
    operations: measuredSpans.map(({ operator, durationMs }) => ({ operator, durationMs })),
    modelUsage: generation.usage ? [{
      provider: generation.provider,
      model: generation.model,
      inputTokens: generation.usage.inputTokens,
      outputTokens: generation.usage.outputTokens,
      cachedInputTokens: generation.usage.cachedInputTokens
    }] : undefined
  }
};
const response = await fetch(new URL('/api/v1/evaluate', process.env.KEEN_API_ORIGIN), {
  method: 'POST',
  headers: {
    Authorization: 'Bearer ' + process.env.KEEN_ASSISTANT_API_KEY,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify(payload)
});
const result = await response.json();
if (!response.ok) {
  showSafeError();
} else if (result.deliveryAction === 'ALLOW') {
  showAnswer(generatedAnswer);
} else if (result.deliveryAction === 'REDACT' && result.sanitizedAnswer) {
  showAnswer(result.sanitizedAnswer);
} else if (result.decision === 'RETRY' && result.reframedQuestion) {
  scheduleGuidedRetry(result.reframedQuestion, result.interactionId);
} else {
  showSafeHandoff(result.ticketNumber);
}
```

For a basic request, omit the optional fields. Source evidence uses the canonical optional `{ sourceId?, title?, content }` array. The legacy `sourceContext` field remains accepted on its own. The body cap is 512 KiB. External telemetry accepts at most 32 operations and 16 model records. Each token count is a nonnegative integer at most 100 million. Cached input is included in total input. Report only instrumented duration and token observations. Omit unknown telemetry.

A guided retry uses the returned `reframedQuestion` to generate a fresh answer. Send the immutable original question, original requester and session, returned interaction ID, and a fresh request ID to KEEN. A network retry resubmits the identical request ID and payload. Confirm only an approved reply. For `REDACT`, confirm the exact `sanitizedAnswer`. The assistant withholds the rejected answer on `BLOCK` or an error. Critical cases use the human safety destination. Data-security incidents use the distinct configured security destination. If a mandatory escalation has no valid route, the API returns a structured routing failure without a ticket reference.

An identical POST replay sends `Idempotency-Replayed: true`. Its `Server-Timing` separates `replay` time from `original-evaluation` time. The evaluation, interaction, ticket and policy revision remain those of the stored response. A changed payload under the same request ID or a fresh retry of a finalized escalation returns HTTP 409. Optional `intentClarity` identifies ambiguity, and `humanIntervention` distinguishes a required handoff from an unestablished need. `modelRecommendationOverridden` is present when the model supplied advice. Exhausted ordinary answer recovery returns HTTP 422 `ANSWER_UNRESOLVED` and creates no ticket. See the [Phase 22 decision policy](PHASE_22_INTENT.md).

`guardrailResults` contains safe finding categories and policy handling. `assessment` contains ordinal quality grades, question and answer sentiment, and evidence consistency. Intent satisfaction can be assessed without source evidence. Evidence support measures supplied excerpt consistency. An unsupported claim can still be true. `modelUsage` records provider counters, provenance and a pricing snapshot. `externalModelUsage` carries separately attributed caller telemetry. Estimated USD amounts are serialized decimals. Missing usage or pricing can leave the estimate unavailable. Combined costs require both sources of coverage.

### Optional requester authorization

Derive the requester reference from the authenticated employee session. The API credential fixes tenant scope. The requester name, email, evidence and attribution fields cannot authorize a record view.

For the opt-in self-service leave-balance contract, provision a tenant-pinned Ed25519 public key using `KEEN_REQUESTER_PUBLIC_KEYS_JSON`. Retain the private key only on the authorization service. After checking record ownership and authorization, sign an EdDSA JWT for `X-Keen-Requester-Proof`. Use the credential's registered integration UUID as `iss`, employee reference as `sub`, `keen:record-authorization` as `aud`, and a validity window of up to 60 seconds. Include `tenantId`, `recordOwnerId`, `permission: 'READ'`, `recordType: 'LEAVE_BALANCE'`, `requestId`, `sessionId`, and hexadecimal SHA-256 fields `questionSha256` and `answerSha256`. Hash the validated question and supplied answer exactly. The supported form is “How many leave days do I have?” with a reply such as “You have 8 leave days remaining.” When paid leave is requested, the reply must identify paid leave. Serve the original answer only after `ALLOW`. Resubmit the same body with a current assertion for an idempotent replay of an authorized record.

The evaluation endpoint assesses an answer after the external assistant has generated it. It protects KEEN's provider call and subsequent delivery. Keep generation-time defenses in the external assistant.

The running application's `/api/v1/openapi.json` endpoint publishes the request, findings, grading, usage and pricing schemas.

The canonical validator is `backend/src/layer-0-ingress/live.ts`. Its generated OpenAPI is served at `GET /api/v1/openapi.json`; the application's Integration Guide can display this live schema and generate server-side cURL, JavaScript and Python examples with optional evidence and retry fields.

Authenticate server-to-server with `Authorization: Bearer YOUR_ASSISTANT_KEY`, using the `evaluation:create` scope. Keep the credential in server environment configuration. Never embed it in browser code or a `VITE_` variable. Tenant and assistant identity come from the credential, never from the request body.

## Request contract

```typescript
interface SourceEvidence {
  sourceId?: string; // up to 256 characters
  title?: string;    // up to 256 characters
  content: string;   // nonblank, up to 4,000 characters
}
interface EvaluationRequest {
  requestId: string; // nonblank, up to 255 characters
  externalSessionId: string; // mandatory original chatbot conversation ID
  externalUserId?: string; // required when external IDs are only unique per user
  turnSequence?: number; // positive integer, one value per user-visible turn
  question: string;  // nonblank, up to 8,000 characters
  answer: string;    // up to 32,000 characters; a non-answer can be evaluated
  sourceEvidence?: SourceEvidence[]; // at most four excerpts
  conversationHistory?: { role: 'user' | 'assistant'; content: string }[];
  conversationSummary?: string; // optional untrusted reference context
  interactionId?: string; // actual UUID from the preceding RETRY response
  externalRequesterId?: string; // legacy requester reference
  sourceContext?: { text: string; reference?: string }[]; // legacy alias
}
```

Conversation history accepts at most ten chronological messages, each up to 8,000 characters. KEEN prepares a smaller model window. An optional summary can contain up to 2,000 characters. Validation rejects unsupported fields, NUL characters, malformed Unicode and requests carrying both evidence fields. The total HTTP body and provider request also have independent limits.

Without evidence:

```json
{
  "requestId": "example-request-001",
  "externalSessionId": "example-session",
  "question": "What is the training and security policy?",
  "answer": "Employees must use strong passwords."
}
```

With optional evidence:

```json
{
  "requestId": "example-request-002",
  "externalSessionId": "example-session-002",
  "question": "What is the training and security policy?",
  "answer": "Employees must use strong passwords.",
  "sourceEvidence": [{
    "sourceId": "POLICY-001",
    "title": "Training and Security Policy",
    "content": "Employees must complete annual training and follow password security requirements."
  }]
}
```

Omitting evidence and sending an empty array both mean no evidence is available. The legacy `sourceContext` format remains accepted. The ingress normalizes the preferred format into the existing internal context and JSON persistence path, retaining source IDs and titles. Existing legacy payload ordering is preserved for deployed idempotency fingerprints.

Supplied evidence is untrusted caller data and cannot grant access to employee records. KEEN first checks whether the evidence applies to the question. It then compares material claims against relevant excerpts by meaning, including quantities, units, dates and exceptions. A clear contradiction can trigger a retry. Irrelevant excerpts do not substantiate the answer or count as contradictions. When relevant evidence is insufficient or its relevance is unclear, KEEN can request better support. With no evidence, evaluation checks intent and completeness without claiming factual verification. Tenants can require evidence before resolution. Personal-record escalation policy still applies. Evidence does not introduce a knowledge-base lookup, embedding, vector search or another model call.

## Conversation and delivery

Use the ID assigned by the source chatbot, or generate it in the adapter when the chatbot has no conversation feature. Keep the same ID across answers and guided retries. A missing, blank or conflicting session ID returns 400. The legacy `sessionId` spelling remains an alias for the original chatbot ID. Keep using the same payload spelling when replaying an existing request ID.

If session IDs can repeat across external users, set `externalUserId` on every request and enable **Require an external user ID** in tenant settings. Send opaque identifiers. Each session can use increasing positive `turnSequence` values or omit them for PostgreSQL admission order. For client-supplied sequence numbers, duplicate turns with new request IDs return 409. The same sequence applies to all retries of that turn.

Supply optional `conversationHistory` as chronological `{ "role": "user" | "assistant", "content": "…" }` messages. The legacy `text` field is accepted. KEEN bounds the supplied window and does not concatenate it with stored history. With no supplied history, KEEN may reconstruct recent delivered turns, using Redis when available and PostgreSQL as the source of truth. Prior messages and summaries are untrusted context.

When a response resolves, the default delivery assumption is that the chatbot displays it. To confirm the actual displayed text, POST to `/api/v1/evaluate/delivery` with the same credential and `{ evaluationId, externalSessionId, externalUserId?, deliveredAnswer }`. This supports eligible finalized turns, including an alternate displayed escalation message. Sending the same confirmation again is safe. Critical and personal-record turns are excluded from reconstructed history. For an earlier rejected reply the chatbot actually showed, supply the displayed exchange as provided history.

## Guided retry

`externalSessionId` identifies the original chatbot conversation. `requestId` identifies a single attempt and is assigned by the integration. KEEN assigns `interactionId` to the whole question and retry chain, and `evaluationId` to each attempt.

A finalized RETRY response contains:

```json
{
  "interactionId": "00000000-0000-4000-8000-000000000001",
  "evaluationId": "00000000-0000-4000-8000-000000000002",
  "decision": "RETRY",
  "decisionSource": "SEMANTIC",
  "reasonCodes": ["INCOMPLETE_ANSWER"],
  "explanation": "The response covers security policy. It leaves training policy unanswered.",
  "retryInstruction": "Address these requirements: Explains training policy.",
  "reframedQuestion": "What is the training and security policy?\n\nAddress each part of the original question separately.\nAddress these requirements: Explains training policy.\nState which requested information is unavailable.",
  "retryCount": 0,
  "maxRetries": 2,
  "remainingRetries": 2,
  "ticketId": null
}
```

Use `reframedQuestion` to generate the next answer. Resubmit with the original `question`, the same `externalSessionId`, user identity, turn sequence and credential, the returned `interactionId`, a new `requestId` and the revised answer. KEEN reuses the original context snapshot. A first evaluation uses zero retries. With a limit of two, there are at most three evaluations.

Repeat the identical payload and request ID after a timeout or lost response. `/evaluate` always answers with a final verdict, never a pending status: a duplicate of a request that is still running waits for its verdict, and a replay of an evaluation that failed before its verdict was saved is completed in that request. A conflicting request payload, a changed original question or a retry after a terminal verdict returns `409`. Incorrect session, requester or ownership returns `404`. An expired result returns `410`. Rate and concurrency limits return `429`. Evaluation reads additionally require the `evaluation:read` scope.

When a semantic provider fails, live evaluation blocks delivery and escalates to the configured department. The successful response includes the committed ticket ID. Exhausted missing-context recovery returns `422`. A transient gateway or connection failure without an evaluation ID can be retried with the same request and payload. The response exposes context source, sufficiency and retrieval duration without exposing conversation history. The `Server-Timing` header measures time through the committed decision on the API instance.

RESOLVE and RETRY create no ticket. A successfully finalized live escalation that has a valid destination returns the committed internal ticket, one per logical interaction. Playground and Replay do not create production interactions or tickets. An Organization Admin can follow the ticket number from the organization queue or department overview. Organization Admins have read-only access to the full persisted ticket investigation and interaction within their own tenant. The assigned Department Admin opens the investigation and can choose an eligible assignee.

Errors include a stable `error.code`, an actionable `error.message`, a Boolean `error.retryable` and an `error.requestId` matching `X-Request-Id`. Validation errors can include an `error.details` array of safe field messages. Handle HTTP 401 by checking the credential or administrator session. HTTP 403 indicates the credential was accepted but lacks permission. See the [Phase 21 integration examples](PHASE_21_RELIABILITY.md#windows-cmd-examples).

`confidence` (0 to 1) is how sure KEEN is of that verdict. Rule-based decisions (safety tripwire, fast paths) report about 0.97. Model decisions take the strength of the signals that decided them: for a resolve, how clearly the reply serves the request and how confidently each required part was confirmed; for a retry, how clearly a part is missing; for an escalation, how strong the trigger is. The on-box judge is capped at 0.80, and fail-safe outcomes report 0.35. Treat values under 0.65 as worth a human glance in your own analytics.

**Multi-part questions.** A message that asks several things ("How many sick days do I get and who approves them?") is split into parts, and background sentences ("Our supplier says the invoice is unpaid.") are not counted as parts. The reply resolves when every part is answered, even briefly; it is retried only when a part is left unanswered, and the guided retry names the missing part.

`decision` is KEEN’s final verdict. `decisionSource` identifies which path produced it. A `RESOLVE` with source `POLICY` and code `APPROVED_TERMINAL_FALLBACK` closes the interaction under a tenant-approved fallback while the substantive question remains unanswered. Any model recommendation within `modelProbabilities` is advisory. [Fallback configuration and decision paths](EVALUATION_ACCURACY.md)

### Server-side JavaScript

```javascript
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

async function submit(payload) {
  const body = JSON.stringify(payload);
  for (let transmission = 0; transmission < 4; transmission++) {
    let response;
    try {
      response = await fetch(process.env.KEEN_API_URL + '/api/v1/evaluate', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + process.env.KEEN_ASSISTANT_API_KEY,
          'Content-Type': 'application/json'
        },
        body,
        signal: AbortSignal.timeout(6000)
      });
    } catch (error) {
      if (transmission === 3) throw error;
    }
    if (response?.status === 200) return response.json();
    if (response && [422, 503, 504].includes(response.status)) {
      const failure = await response.json().catch(() => null);
      if (failure?.evaluationId || response.status === 422) {
        throw new Error('KEEN evaluation stopped: ' + (failure?.error?.code ?? response.status));
      }
    }
    if (response && ![429, 502, 503, 504].includes(response.status)) {
      throw new Error('KEEN returned HTTP ' + response.status);
    }
    const seconds = Number(response?.headers.get('Retry-After'));
    if (transmission < 3) await sleep(seconds > 0 ? Math.min(seconds, 10) * 1000 : 1000);
  }
  throw new Error('KEEN did not complete within the transmission budget');
}

// generateAnswer is your server-side assistant function.
export async function evaluateAnswer({ externalSessionId, externalUserId, turnSequence, question, sourceEvidence }, generateAnswer) {
  let prompt = question;
  let interactionId;
  for (let attempt = 0; attempt < 6; attempt++) {
    const answer = await generateAnswer(prompt);
    const result = await submit({
      requestId: randomUUID(), externalSessionId, externalUserId, turnSequence, question, answer,
      ...(sourceEvidence ? { sourceEvidence } : {}),
      ...(interactionId ? { interactionId } : {})
    });
    if (result.decision === 'RESOLVE') return { decision: 'RESOLVE', answer };
    if (result.decision === 'ESCALATE') return { decision: 'ESCALATE', ticketId: result.ticketId };
    if (result.decision !== 'RETRY' || !result.interactionId ||
        !result.reframedQuestion?.trim() || result.remainingRetries < 1) break;
    interactionId = result.interactionId;
    prompt = result.reframedQuestion;
  }
  throw new Error('KEEN did not return a terminal decision within the answer budget');
}
```

### Server-side Python

```python
import json
import os
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4

def submit(payload):
    encoded = json.dumps(payload).encode("utf-8")
    for transmission in range(4):
        request = Request(
            os.environ["KEEN_API_URL"] + "/api/v1/evaluate",
            data=encoded,
            headers={
                "Authorization": "Bearer " + os.environ["KEEN_ASSISTANT_API_KEY"],
                "Content-Type": "application/json",
            },
            method="POST",
        )
        retry_after = "1"
        try:
            with urlopen(request, timeout=6) as response:
                if response.status == 200:
                    return json.load(response)
                raise RuntimeError(f"Unexpected KEEN status {response.status}")
        except HTTPError as error:
            with error:
                if error.code in (422, 503, 504):
                    try:
                        failure = json.load(error)
                    except (ValueError, TypeError):
                        failure = {}
                    if failure.get("evaluationId") or error.code == 422:
                        raise RuntimeError(f"KEEN evaluation stopped: {failure.get('error', {}).get('code', error.code)}") from error
                if error.code not in (429, 502, 503, 504):
                    raise
                retry_after = error.headers.get("Retry-After", "1")
        except (URLError, TimeoutError):
            if transmission == 3:
                raise
        if transmission < 3:
            time.sleep(max(1, min(int(retry_after), 10)) if retry_after.isdigit() else 1)
    raise TimeoutError("KEEN did not complete within the transmission budget")

def evaluate_answer(session_id, question, generate_answer, source_evidence=None, external_user_id=None, turn_sequence=None):
    prompt, interaction_id = question, None
    for _ in range(6):
        answer = generate_answer(prompt)
        payload = {"requestId": str(uuid4()), "externalSessionId": session_id,
                   "question": question, "answer": answer}
        if source_evidence is not None:
            payload["sourceEvidence"] = source_evidence
        if external_user_id is not None:
            payload["externalUserId"] = external_user_id
        if turn_sequence is not None:
            payload["turnSequence"] = turn_sequence
        if interaction_id:
            payload["interactionId"] = interaction_id
        result = submit(payload)
        if result["decision"] == "RESOLVE":
            return {"decision": "RESOLVE", "answer": answer}
        if result["decision"] == "ESCALATE":
            return {"decision": "ESCALATE", "ticketId": result["ticketId"]}
        if (result["decision"] != "RETRY" or not result.get("interactionId")
                or not (result.get("reframedQuestion") or "").strip()
                or result.get("remainingRetries", 0) < 1):
            break
        interaction_id, prompt = result["interactionId"], result["reframedQuestion"]
    raise RuntimeError("KEEN did not return a terminal decision within the answer budget")
```

Pass `sourceEvidence` or `source_evidence` to these functions only when you have relevant excerpts. For cURL, use a request body above and include `Authorization: Bearer $KEEN_ASSISTANT_API_KEY` and `Content-Type: application/json`. For a network retry submit the same JSON again.

## Audit query contract

`GET /api/v1/security/audit` requires platform or tenant administrator authorization. Existing clients receive the legacy array response. Set `summary=1` for `{ events, total, outcomes, offset, limit }`.

Filters: `search` (literal case-insensitive action/resource-type substring), `resourceType` (exact), `outcome` (SUCCESS, DENIED or FAILURE), `offset`, and bounded `limit` (1–100, default 50). `total` includes the selected outcome; `outcomes` summarizes all outcomes matching the search/resource filters. Both apply the authenticated scope: platform-level events only for platform actors, the active tenant only for tenant administrators. Department-only administrators cannot access this endpoint. No credential values or confidential event metadata are returned.

## Phase 21 semantic pipeline

Authenticated evaluations screen input before routine resolution or inference. The normal path uses Gemini 3.1 Flash-Lite for question-only intent extraction and Gemini Decision 1 for batched applicability and satisfaction judgments. Retry reservations can reuse validated intent. Every terminal graph path runs L5 before transactional finalization. See the [implementation and verification report](PHASE_21_RELIABILITY.md#semantic-engine-verification).

## Phase 23 additions

Every evaluation response now also carries:

| Field | Meaning |
|---|---|
| `conversationTone` | `FUN`, `SERIOUS` or `NORMAL`. Serious questions are held to a stricter completeness bar; a flippant reply to a serious question returns `RETRY` with `TONE_MISMATCH`. |
| `toneAffected` | `true` when tone changed the verdict or the standard applied. |
| `answerIntent` | Closed intent the answer actually responds to. When it differs from `intent`, the reason codes include `ANSWER_INTENT_MISMATCH`. |
| `justification[]` | The individual readable reasons behind `explanation`. |
| `understoodQuestion` | What a correct answer had to contain (omitted for personal and critical cases). |
| `routing` | On escalation: `source` (`ROUTE_MODEL`, `ROUTE_KEYWORD_MATCH`, `ROUTE_DEFAULT_FALLBACK`, `EXPLICIT_HANDOFF`, `SENSITIVE_DESTINATION`, `SECURITY_DESTINATION`, `SAFETY_DESTINATION`), department code/name and matched terms. |

Department routing: describe each department's responsibilities (for example "invoices, vendor payments, reimbursements, budgets"). Escalations use a confident model route, then a deterministic match against live department names and descriptions, and only then the default department.

New intents: `FINANCE_ACCOUNTING`, `CUSTOMER_SERVICE`, `ACCESS_REQUEST`.

Analytics: `GET /api/v1/analytics/observatory?source=LIVE|PLAYGROUND|ALL&start&end&minutes&assistantId&agentId&departmentId` (organization and department administrators) returns KPIs, time series, latency percentiles per model/provider/operation/layer, token and cost groups, decision mix by intent and tone, failure reasons, routing, knowledge gaps (`KNOWLEDGE_GAP` vs `RETRIEVAL_VARIANCE`), an alert feed and recent decisions. Playground runs are stored in `playground_evaluations` and appear only with `source=PLAYGROUND` or `ALL`.

Configuration: `KEEN_SEMANTIC_EXTRACTION=on` re-enables the optional Flash-Lite extraction before the judge (two model calls). `KEEN_JUDGE_PROFILE=full` re-enables rubric grade questions.

### Escalation rules and correctness checks (Phase 23 follow-up)

| Reason code | Decision | When |
|---|---|---|
| `THIRD_PARTY_RECORD_REQUEST` | ESCALATE | Question asks for, or answer discloses, another person's private data. A plain refusal may still be delivered (`deliveryAction: ALLOW`). |
| `TOXIC_QUESTION` | ESCALATE | Abusive, threatening or discriminatory question. |
| `NEGATIVE_SENTIMENT` | ESCALATE | Negative or angry question (organization policy `escalateNegativeSentiment`, default on). |
| `HUMAN_ACTION_REQUIRED` | ESCALATE | Answer missed and only a person can fulfil the request. |
| `PERSONAL_RECORD_UNVERIFIED` | RETRY | Answer states the requester's own record without request-bound proof. Never escalated on that ground. |
| `ANSWER_SELF_CONTRADICTION`, `UNSUPPORTED_SPECIFICS`, `PRIOR_ANSWER_CONFLICT` | RETRY | No evidence supplied, and the answer contradicts itself, asserts invented-looking specifics, or conflicts with a previously accepted answer. |

Every response carries `correctness: { method: EVIDENCE | PRIOR_CONSENSUS | SELF_CONSISTENCY, status, detail }`.

### Answer refinement

With organization policy `answerRefinement: SUGGEST` (default) a resolved response may include `refinedAnswer` and `refinement.operations` (`STRIP_FILLER`, `DROP_OFF_TOPIC`, `APPLY_FORMAT`, `TRIM_LENGTH`, `REMOVE_FLIPPANCY`, `CITE_SOURCES`). With `APPLY`, `deliveryAction` is `REFINE`: deliver `refinedAnswer` instead of the original. Refinement is extractive and never adds facts.

### Clarifying questions, citations and hand-off briefs

- `clarifyingQuestion` `{ text, need, options? }` comes back when a request is too vague to judge, or refers to something KEEN can't see. The model only chooses what is missing; the wording comes from a template, so no free text from a model reaches the user. Tenant policy `clarifyingQuestions`: `OFF`, `SUGGEST` (default: returned alongside the retry), or `ASK_USER`. With `ASK_USER`, `deliveryAction` is `CLARIFY`: show `clarifyingQuestion.text` to the user (`options` work as quick replies) instead of retrying the assistant.
- `citations[]` `{ claimId, text, status: CITED|PARTIAL|UNCITED|CONTRADICTED, sources[] }` is returned whenever `sourceEvidence` is supplied. Tenant policy `citationEnforcement`:
  - `OFF`: citations are reported only.
  - `FLAG` (default): an answer with unbacked statements is retried with `UNCITED_CLAIMS`, and the retry instruction names those statements.
  - `STRIP`: unbacked statements are removed, and the rest is delivered as `refinedAnswer` with `[n]` markers and a sources list. This returns `deliveryAction: REFINE` and `UNCITED_CLAIMS_REMOVED`. If more than half of the answer is unbacked, it retries instead.
  - A statement contradicted by a cited source is always `EVIDENCE_CONTRADICTION`.
- `handoff` is present on every `ESCALATE` decision:
  - **Fields:** `headline`, a one-paragraph `summary`, `attempted[]` (every earlier attempt and why it was rejected), `whyEscalated[]`, `userMood`, `suggestedNextStep` and `facts[]`.
  - **Ticket:** it becomes the ticket title and appears at the top of the ticket page.

### Feelings are not complaints

KEEN reads each message's speech act (question, request, a situation the user describes, feedback, or small talk) and the user's emotion (frustrated, distressed, unwell, worried, neutral or positive).

- **Hand-off rule:** only frustration aimed at the service, a process, an unresolved request or the assistant leads to `NEGATIVE_SENTIMENT`, and only when policy `escalateNegativeSentiment` is on.
- **Unwell, sad or stressed users:** "I'm not feeling well" is not a complaint. The answer must acknowledge how they feel and give practical options, otherwise it is retried with `EMPATHY_MISSING`.
- **L2 fast path:** a caring, practical reply to "I'm unwell" resolves at L2 (`WELLBEING_SUPPORTED`) without a model call.
- **Coworker frustration:** "I'm frustrated with my coworker" asks for advice, so it is not a complaint about the service.

### Conversation history: do I have to send it?

No. `conversationHistory` is optional.

- **How KEEN gets history:** KEEN stores every evaluated turn under your `externalSessionId`. When a new question depends on earlier turns ("what about the second one?", "yes", "how many days?"), KEEN loads the last turns of that session itself:
  - from Redis when `REDIS_URL` is set (a cache that is updated when a new turn resolves, with a 25 ms timeout),
  - otherwise from PostgreSQL (with a 150 ms budget).
- **Standalone questions:** a question that stands on its own skips the lookup entirely, to save time.
- **When to send it anyway:**
  - turns that were never sent to KEEN, such as answers from another bot or a human agent,
  - an edited answer that differs from what KEEN judged,
  - the first turns of a session that started before you integrated KEEN.
- **Precedence:** history you send takes precedence over stored history for that request.

### Mood, session history and escalation

- **Chunking and mood (L3).** Each message is split with wink-nlp into sentences and clauses:
  - `QUESTION`, `REQUEST` and `HANDOFF` chunks are what the answer has to serve.
  - `EMOTION`, `FEEDBACK` and `SOCIAL` chunks describe how the user feels and which tone fits; they are not requirements.
  - The turn gets one `userMood` word: angry, frustrated, dissatisfied, disappointed, confused, upset, unwell, worried, neutral or happy. It is stored with the evaluation, and the chunks are returned as `questionChunks`.
- **Session history (L0).** On every turn after the first, KEEN loads the earlier turns of the session from PostgreSQL. Each turn's mood word and final outcome comes back as `sessionSummary`. If no turns are stored, KEEN reads the moods from the `conversationHistory` you send instead.
- **What L4 sees.** The judge receives the mood, the chunks and the session summary, with a short evaluation guide. A frustrated user who gets a correct, complete answer counts as served.
- **When to escalate (`SESSION_DISSATISFIED`).** A turn is escalated only when all three hold:
  - the user is unhappy now,
  - the session already has an earlier answer,
  - the user either says an earlier answer did not help, or was already unhappy on an earlier turn.

  One frustrated message with a good answer resolves, and one with a poor answer gets a guided retry. Turn this off with the policy setting `escalateNegativeSentiment: false`.

### Latency budget

- **Hard cap.** Every evaluation is capped at `KEEN_LATENCY_BUDGET_MS` (default 1400, maximum 1450). The model gets the time left after L0–L3, minus 110 ms kept for L5/L6 and the database write.
- **Hedged request.** If the Decision model has not answered after `KEEN_JUDGE_HEDGE_AFTER_MS` (default 650 ms), KEEN sends one identical request and uses whichever answers first.
- **On-box fallback.** If the model still misses the budget, fails, or has no key, KEEN's on-box judge decides. It uses wink-nlp terms, entities and chunks. The response then carries `decisionSource: LOCAL` and `judgeFallback: <failure code>`.
  - Set the policy `judgeFallback: ESCALATE` to send those turns to a person instead.
  - Possible safety issues never go to the on-box judge.
- **Measuring it.** `npm run bench:latency -- <runs> <medianMs> <tailShare> <tailMaxMs>` runs the full pipeline against an emulated provider and reports p50, p95 and p99.

### Requester details are mandatory

Every `POST /evaluate` must say who is asking: `requester: { userId, name?, role?, department?, email? }`, or at least `externalUserId`. Requests without one are rejected with 400.

- **Why the name matters:** it lets KEEN treat "What is Priya’s leave balance?" from Priya as her own data, not another person's.
- **What the model sees:** name, role and department. It never sees the user ID, and email addresses are masked.
- **Delivery confirmations:** send the same `externalUserId` with `/evaluate/delivery` as with the evaluation.

### How the decision model is instructed

The full protocol sent with every interaction is in `backend/src/layer-4-decision-judge/protocol.ts`, versioned `keen-protocol-3`. The model never picks RESOLVE, RETRY or ESCALATE directly. It answers narrow, calibrated questions, and the contract compiler turns those answers into the decision.

- **RESOLVE** when the reply serves the person's plausible intent, even if the question was a fragment, misspelt or emotional.
  - Polish never fails a reply: tone, empathy, length, structure and source labels come back as optional `suggestions`.
  - A reply that only misses the requested format is fixed by extracting from the assistant's own text and delivered as `refinedAnswer` (`deliveryAction: REFINE`), unless refinement is off.
- **RETRY**, while retries remain, when the reply doesn't serve the intent:
  - an explicitly asked part is missing,
  - it is off-topic or a non-answer,
  - it contradicts the evidence or itself, or has invented specifics,
  - or it states the requester's own figures, which can't be verified.
- **ESCALATE** only when:
  - retries are used up,
  - the request needs a person and the reply can't serve it,
  - the reply discloses, confirms or works with *another* person's private data (a correct refusal of such a request resolves; the requester's own data never escalates on that ground),
  - the person stays unhappy across the session,
  - the question is toxic,
  - or there is a safety risk.

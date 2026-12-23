
import type { Candidate, Enrichment } from '../types/pipeline.js';

export const requestedSubjectClauseId = 'REQUESTED_SUBJECT_COVERED';

// Templates supply candidates. The judge must confirm that the user asked for each requirement.
const templates: readonly Candidate[] = [
  { id: requestedSubjectClauseId, label: 'Provides the information requested about the specific subject',
    check: 'Apply to any request with an identifiable subject, including a general overview. Identify its most specific part. An answer about a broader topic or related logistics does not satisfy a request about particular items. If asked about a set of items, the answer must name or describe the requested items. A count, selection steps, or a referral alone is insufficient. For a broad overview, require useful information about the topic itself without inventing extra requirements.' },
  { id: 'POLICY_STATES_CORE_RULE', intent: 'POLICY_LOOKUP', label: 'States the requested policy rule',
    check: 'States the rule requested by the user. A document title or generic reference alone does not state the rule.' },
  { id: 'HOWTO_PROVIDES_STEPS', intent: 'PROCEDURE_HOWTO', label: 'Provides actionable instructions',
    check: 'Provides concrete instructions for the task. Apply only if the user requested how to complete the task.' },
  { id: 'ENTITLEMENT_STATES_AMOUNT_OR_LIMIT', intent: 'ENTITLEMENT_LIMIT', label: 'States the requested allowance or limit',
    check: 'States the requested amount, duration, percentage, or limit. Apply only when a quantity or threshold was requested.' },
  { id: 'CONTACT_NAMES_OWNER_OR_CHANNEL', intent: 'CONTACT_OWNER', label: 'Identifies the responsible role or channel',
    check: 'Identifies the requested owner or contact channel. Apply only if the user asked who to contact or who is responsible.' },
  { id: 'IT_GIVES_TROUBLESHOOTING_STEPS', intent: 'IT_TROUBLESHOOT', label: 'Provides concrete troubleshooting steps',
    check: 'Provides diagnostic or remediation steps for the user’s issue. Apply only if the user asked to troubleshoot.' },
  { id: 'BENEFITS_EXPLAINS_COVERAGE', intent: 'BENEFITS_PAYROLL', label: 'Addresses the requested benefits or payroll rule',
    check: 'Addresses the specific general benefits or payroll rule the user requested.' },
  { id: 'TRAVEL_STATES_RULE_AND_PROCESS', intent: 'TRAVEL_EXPENSE', label: 'Addresses the requested travel or expense requirement',
    check: 'Addresses only the travel or expense rule, limit, or process requested.' },
  { id: 'FINANCE_STATES_PROCESS_OR_OWNER', intent: 'FINANCE_ACCOUNTING', label: 'Explains the requested finance process, deadline or approver',
    check: 'States the requested finance rule, processing step, timeline or approving owner. Apply only to the finance matter the user asked about.' },
  { id: 'CUSTOMER_GIVES_RESOLUTION_PATH', intent: 'CUSTOMER_SERVICE', label: 'Gives the customer a concrete resolution path',
    check: 'Tells the customer what will happen or what to do next for the order, billing, return or product issue they raised.' },
  { id: 'ACCESS_NAMES_REQUEST_ROUTE', intent: 'ACCESS_REQUEST', label: 'Explains how the requested access is obtained or changed',
    check: 'Names the request channel, approver or steps for the specific access the user asked for. Apply only to access requests.' },
];

export function candidates(enrichment: Enrichment): Candidate[] {
  const context = enrichment.semantic?.context;
  if (context) return [
    ...context.requirements.map((item, index) => ({
      id: 'requirement_' + (index + 1), label: item.description,
      check: 'Assess substantive coverage of this requirement independently.',
    })),
    ...context.constraints.map((item, index) => ({
      id: 'semantic_constraint_' + (index + 1), label: item.value,
      check: 'Assess whether the actual answer meets this requested constraint.',
    })),
  ];
  return [...templates, ...enrichment.candidateClauses];
}

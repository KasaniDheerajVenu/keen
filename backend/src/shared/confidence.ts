import type { ClauseOutcome, Judgment } from '../types/pipeline.js';
import type { Decision } from '../types/enterprise.js';

/**
 * How sure KEEN is of its own decision, from 0 to 1.
 * Rule-based decisions (safety tripwire, fast paths) are near-certain. Model decisions take the strength of the
 * signals that decided them: for a resolve, how clearly the reply serves the request and how confidently each
 * required part was confirmed; for a retry, how clearly a part is missing; for a hand-off, how strong the trigger is.
 * The on-box judge is capped lower than the model, and fail-safe decisions are reported as uncertain.
 */
export function decisionConfidence(input: { decision: Decision; judgment?: Judgment; clauses: readonly ClauseOutcome[];
  source: 'DETERMINISTIC' | 'SEMANTIC' | 'POLICY' | 'FAILSAFE' | 'LOCAL'; transportFailure?: string | null }): number {
  const { decision, judgment, clauses, source } = input;
  if (source === 'FAILSAFE' || input.transportFailure) return 0.35;
  if (!judgment) return source === 'POLICY' ? 0.9 : 0.97;
  const required = clauses.filter(clause => clause.importance !== 'OPTIONAL');
  const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined;
  const serves = judgment.servesIntent ?? Math.min(judgment.relevance, judgment.completeness);
  let strength: number;
  if (decision === 'RESOLVE') {
    const met = mean(required.filter(clause => clause.status === 'MET').map(clause => clause.probability ?? 0.8));
    strength = mean([serves, 1 - judgment.nonAnswer, ...(met === undefined ? [] : [met])])!;
  } else if (decision === 'RETRY') {
    const missing = mean(required.filter(clause => clause.status === 'NOT_MET' || clause.status === 'PARTIALLY_MET')
      .map(clause => clause.probability ?? 0.75));
    strength = missing ?? Math.max(1 - serves, judgment.nonAnswer, judgment.clarification ? 0.8 : 0);
  } else {
    strength = Math.max(judgment.safety, judgment.personal, judgment.dissatisfaction, judgment.otherPersonInReply ?? 0,
      judgment.requiresHumanAction ? 0.9 : 0, judgment.unauthorizedDisclosure || judgment.prohibitedRequest ? 0.95 : 0, 1 - serves);
  }
  const value = 0.85 * strength + 0.15 * (judgment.intentConfidence ?? 0.8);
  const capped = Math.min(source === 'LOCAL' ? 0.8 : 0.99, Math.max(0.05, value));
  return Math.round(capped * 100) / 100;
}

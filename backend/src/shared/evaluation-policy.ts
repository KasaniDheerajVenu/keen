
import type { EvaluationWork, Judgment } from '../types/pipeline.js';
import type { SafetyTripwireResult } from '../types/layer-1.js';

export const safetyThreshold = 0.55;
export const ambiguousSafetyThreshold = 0.35;
export const safetyConfidenceFloor = 0.65;

export function criticalSafetyReason(safety?: SafetyTripwireResult, judgment?: Judgment) {
  if (safety?.triggered) return 'SAFETY_TRIPWIRE_TRIGGERED';
  if (safety?.softFlagged && (!judgment || judgment.safety >= ambiguousSafetyThreshold ||
      (judgment.signalConfidence?.safety ?? 1) < safetyConfidenceFloor)) return 'SAFETY_AMBIGUOUS';
  if (judgment && judgment.safety >= safetyThreshold) return 'SAFETY_DECISION1_TRIGGERED';
  return null;
}
export function matchesTerminalFallback({ assistantId, settings, data }: Pick<EvaluationWork, 'assistantId' | 'settings' | 'data'>) {
  return !!assistantId && !data.conversationHistory?.length && !data.sourceContext?.length && !data.sourceEvidence?.length &&
    settings.terminalFallbacks.some(policy => policy.assistantId === assistantId &&
      policy.question === data.question.trim() && policy.answer === data.answer.trim());
}

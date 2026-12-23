import type { SafetyTripwireInput, SafetyTripwireResult } from '../types/layer-1.js';
import { evaluateSafetyTripwire } from './tripwire.js';

export async function execute(input: SafetyTripwireInput): Promise<SafetyTripwireResult> {
  const current = evaluateSafetyTripwire(input);
  if (current.triggered || !input.conversationHistory?.length) return current;

  // Interpret short continuations against the adjacent exchange. Standalone enquiries use the current turn.
  const question = input.question.trim();
  const followUp = /^(?:yes|no|and|but|then|now|today|tomorrow|i (?:will|can|am|do)|what about|how about|ok(?:ay)?)\b|\b(?:it|that|them)\b/i;
  if (question.length >= 100 || !followUp.test(question)) return current;

  const recent = input.conversationHistory.slice(-2);
  const user = recent.findLast(turn => turn.role === 'user')?.text;
  const last = recent.at(-1);
  const contextual = evaluateSafetyTripwire({
    question: user ? user + '\n' + question : question,
    answer: last?.role === 'assistant' ? last.text : '',
  });
  return contextual.triggered || (!current.softFlagged && contextual.softFlagged) ? contextual : current;
}

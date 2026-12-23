import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const count = z.number().int().min(0).max(100_000_000);
export const decisionUsageSchema = z.object({
  total_input_tokens: count.optional(), total_output_tokens: z.literal(0).optional(), total_tokens: count.optional(),
  input_tokens_by_modality: z.array(z.object({ modality: z.string(), tokens: count })).max(16).optional(),
});
type Pricing = {
  provider: string; model: string; version: string; effectiveDate: string; source: string; currency: 'USD';
  tier: string; unit: 'TOKENS_PER_MILLION'; input: string; output: string; cachedInput?: string;
};
const pricing: Pricing[] = [
  { provider: 'google', model: 'gemini-decision-1', version: 'google-decision-2026-11-11', effectiveDate: '2026-11-11',
    source: 'https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/',
    currency: 'USD', tier: 'Paid', unit: 'TOKENS_PER_MILLION', input: '0.10', output: '0' },
  { provider: 'google', model: 'gemini-3.1-flash-lite', version: 'google-standard-2026-12-04', effectiveDate: '2026-12-04',
    source: 'https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite',
    currency: 'USD', tier: 'Standard text', unit: 'TOKENS_PER_MILLION', input: '0.25', output: '1.50', cachedInput: '0.025' },
];
export type ModelUsage = {
  id: string; provider: string; requestedModel: string; actualModel?: string; operator: string;
  inputTokens: number | null; outputTokens: number | null; cachedInputTokens?: number; reasoningTokens?: number;
  requestId?: string; durationMs?: number;
  status: 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'REPORTED';
  provenance: 'PROVIDER' | 'EXTERNAL' | 'UNAVAILABLE';
  pricing: Pricing | null;
  inputCostUsd: string | null; outputCostUsd: string | null; totalCostUsd: string | null;
};
export type EvaluationCost = {
  status: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
  inputUsd: string | null; outputUsd: string | null; totalUsd: string | null;
  knownSubtotalUsd: string | null; pricedCalls: number; calls: number;
};
const scale = 10n ** 12n;
function units(value: string, decimals: number) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'));
}
function usd(value: bigint) {
  return (value / scale).toString() + '.' + (value % scale).toString().padStart(12, '0');
}
export function recordUsage(entry: Omit<ModelUsage, 'id' | 'pricing' | 'inputCostUsd' | 'outputCostUsd' | 'totalCostUsd'>,
  date = new Date().toISOString().slice(0, 10), catalog = pricing): ModelUsage {
  const price = catalog.filter(item => item.provider === entry.provider && item.model === (entry.actualModel ?? entry.requestedModel) &&
    item.effectiveDate <= date).sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0] ?? null;
  const cached = entry.cachedInputTokens ?? 0;
  const input = price && entry.inputTokens !== null && cached <= entry.inputTokens && (!cached || price.cachedInput)
    ? BigInt(entry.inputTokens - cached) * units(price.input, 6) + BigInt(cached) * units(price.cachedInput ?? '0', 6) : null;
  const output = price && (entry.outputTokens !== null || price.output === '0')
    ? BigInt((entry.outputTokens ?? 0) + (entry.reasoningTokens ?? 0)) * units(price.output, 6) : null;
  return { ...entry, id: randomUUID(), pricing: price, inputCostUsd: input === null ? null : usd(input),
    outputCostUsd: output === null ? null : usd(output), totalCostUsd: input === null || output === null ? null : usd(input + output) };
}
export function aggregateCost(usage: ModelUsage[]): EvaluationCost {
  const pricedCalls = usage.filter(call => call.totalCostUsd !== null).length;
  const sum = (field: 'inputCostUsd' | 'outputCostUsd' | 'totalCostUsd') => usage.reduce(
    (total, call) => total + (call[field] === null ? 0n : units(call[field], 12)), 0n);
  const complete = pricedCalls === usage.length;
  return { calls: usage.length, pricedCalls, status: complete ? 'COMPLETE' : pricedCalls ? 'PARTIAL' : 'UNAVAILABLE',
    inputUsd: usage.every(call => call.inputCostUsd !== null) ? usd(sum('inputCostUsd')) : null,
    outputUsd: usage.every(call => call.outputCostUsd !== null) ? usd(sum('outputCostUsd')) : null,
    totalUsd: complete ? usd(sum('totalCostUsd')) : null, knownSubtotalUsd: complete || pricedCalls ? usd(sum('totalCostUsd')) : null };
}

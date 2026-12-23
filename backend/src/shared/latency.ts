import type { Settings } from '../types/enterprise.js';

/**
 * Live latency budget. Every evaluation must answer in under 1,500 ms at p95, so the whole pipeline gets a hard
 * deadline (default 1,400 ms, leaving room for the response to travel). Tenant settings can tighten it, never
 * loosen it. The Decision model gets whatever is left after L0–L3, minus a reserve for L5/L6 and the database write.
 */
const ceiling = 1450;
export function latencyBudgetMs(env: NodeJS.ProcessEnv = process.env) {
  const configured = Number(env.KEEN_LATENCY_BUDGET_MS ?? 1400);
  return Math.max(300, Math.min(ceiling, Number.isFinite(configured) ? configured : 1400));
}
export function evaluationBudgetMs(settings: Pick<Settings, 'evaluationTimeoutMs'>) {
  return Math.min(settings.evaluationTimeoutMs, latencyBudgetMs());
}
/** Time kept back after the model call for L5, L6 and the database write. */
export const finalizeReserveMs = 200;
/** Below this much time left, the model is not called at all and the on-box judge decides. */
export const minimumModelWindowMs = 260;
/** Fire a second, identical model request if the first has not answered by then (hedged request, cuts the tail). */
export function hedgeAfterMs(env: NodeJS.ProcessEnv = process.env) {
  const configured = Number(env.KEEN_JUDGE_HEDGE_AFTER_MS ?? 650);
  return Number.isFinite(configured) && configured > 0 ? configured : 0;
}

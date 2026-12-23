import type {
  LayerEvalCaseResult,
  LayerEvalOptions,
  LayerEvalReport,
} from '../types/index.js';

function percentile(sortedValues: readonly number[], pct: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sortedValues.length) - 1),
  );
  return Math.round((sortedValues[idx] ?? 0) * 100) / 100;
}

/**
 * Executes a standalone evaluation suite against a single layer node's `execute()` function.
 */
export async function runLayerEval<TInput, TOutput, TExpected>(
  options: LayerEvalOptions<TInput, TOutput, TExpected>,
): Promise<LayerEvalReport<TOutput>> {
  const results: LayerEvalCaseResult<TOutput>[] = [];

  for (const testCase of options.cases) {
    const t0 = performance.now();
    const actual = await options.execute(testCase.input);
    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    const verification = options.verify(actual, testCase.expected, testCase);

    results.push({
      caseId: testCase.caseId,
      passed: verification.passed,
      latencyMs,
      actual,
      failureReason: verification.failureReason,
    });
  }

  const passedCases = results.filter((item) => item.passed).length;
  const totalCases = results.length;
  const sortedLatencies = results.map((item) => item.latencyMs).sort((a, b) => a - b);

  return {
    nodeId: options.nodeId,
    totalCases,
    passedCases,
    failedCases: totalCases - passedCases,
    passRate: totalCases === 0 ? 1 : Math.round((passedCases / totalCases) * 10000) / 100,
    p50LatencyMs: percentile(sortedLatencies, 50),
    p95LatencyMs: percentile(sortedLatencies, 95),
    results,
  };
}

export function printLayerEvalReport<TOutput>(report: LayerEvalReport<TOutput>): void {
  console.log(`\n=== Standalone Layer Judge: ${report.nodeId} ===`);
  console.log(
    `Passed: ${report.passedCases}/${report.totalCases} (${report.passRate}%) | p50: ${report.p50LatencyMs}ms | p95: ${report.p95LatencyMs}ms`,
  );

  for (const result of report.results) {
    const badge = result.passed ? '[PASS]' : '[FAIL]';
    const detail = result.failureReason ? ` -> ${result.failureReason}` : '';
    console.log(`  ${badge} ${result.caseId} (${result.latencyMs}ms)${detail}`);
  }
}

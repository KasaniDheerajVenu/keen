import { randomUUID } from 'node:crypto';
import type { ContextInfo } from '../types/pipeline.js';

export async function httpBenchmark(url: string, token: string, concurrency: number, sample: readonly Record<string, unknown>[]) {
  const durations: number[] = [];
  const model: number[] = [];
  const context: number[] = [];
  const postgres: number[] = [];
  const redis: number[] = [];
  const statuses: Record<string, number> = {};
  const sources: Record<string, number> = {};
  const percentile = (values: number[], fraction: number) => values.length
    ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]!.toFixed(2) : null;
  let cursor = 0;
  const start = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (cursor < sample.length) {
      const input = sample[cursor++]!;
      const started = performance.now();
      try {
        const response = await fetch(url, {
          method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: randomUUID(), externalSessionId: randomUUID(), ...input }),
          signal: AbortSignal.timeout(10000),
        });
        const body = await response.json() as { context?: ContextInfo };
        const code = String(response.status);
        statuses[code] = (statuses[code] ?? 0) + 1;
        if (body.context) {
          const source = String(body.context.source);
          sources[source] = (sources[source] ?? 0) + 1;
          context.push(body.context.latencyMs);
          if (body.context.postgresMs !== undefined) postgres.push(body.context.postgresMs);
          if (body.context.redisMs !== undefined) redis.push(body.context.redisMs);
        }
        const inference = /(?:^|,\s*)model;dur=([\d.]+)/.exec(response.headers.get('Server-Timing') ?? '');
        if (inference) model.push(Number(inference[1]));
      } catch {
        statuses.error = (statuses.error ?? 0) + 1;
      } finally {
        durations.push(performance.now() - started);
      }
    }
  }));
  return { concurrency, samples: sample.length, statuses, sources,
    p50Ms: percentile(durations, .5), p95Ms: percentile(durations, .95), p99Ms: percentile(durations, .99),
    reqPerSecond: (sample.length * 1000 / (performance.now() - start)).toFixed(2),
    modelP95Ms: percentile(model, .95), contextP95Ms: percentile(context, .95),
    postgresP95Ms: percentile(postgres, .95), redisP95Ms: percentile(redis, .95) };
}

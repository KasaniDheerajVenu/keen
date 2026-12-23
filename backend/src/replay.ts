import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadDotEnv } from './shared/env.js';

loadDotEnv();
const filename = process.argv[2];
const token = process.env.REPLAY_ACCESS_TOKEN;
const base = process.env.KEEN_API_ORIGIN;
if (!filename || !token || !base) throw new Error('Provide a corpus filename, REPLAY_ACCESS_TOKEN, and KEEN_API_ORIGIN');
const input: unknown = JSON.parse(await readFile(filename, 'utf8'));
const payload = z.object({ records: z.array(z.unknown()).min(1).max(2000) });
const { records } = payload.parse(Array.isArray(input) ? { records: input } : input);
const totals = { processed: 0, labeled: 0, matches: 0, falseResolutions: 0, missedResolutions: 0, modelFailures: 0,
  classified: 0, modelCalls: 0, modelUsageReported: 0, inputTokens: 0, latencyMs: 0 };
const counts: Record<string, number> = {};
const totalsSchema = z.record(z.string(), z.number());
const responseSchema = z.looseObject({ counts: totalsSchema });
for (let index = 0; index < records.length; index += 10) {
  const response = await fetch(new URL('/api/v1/playground/replay', base), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ records: records.slice(index, index + 10) }), signal: AbortSignal.timeout(85000),
  });
  if (!response.ok) throw new Error(`Replay stopped after ${totals.processed} records with HTTP ${response.status}`);
  const { counts: batchCounts, ...body } = responseSchema.parse(await response.json());
  for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
    totals[key] += z.number().parse(body[key]);
  }
  for (const [decision, count] of Object.entries(batchCounts)) counts[decision] = (counts[decision] ?? 0) + count;
}
console.log(JSON.stringify({ ...totals, counts }, null, 2));


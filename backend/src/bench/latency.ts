/**
 * Latency benchmark for the live decision path.
 *
 * Runs the full L0–L6 graph with the real Decision-API client (createJudge: hedging, deadline, local fallback),
 * against an emulated provider whose response time follows a heavy-tailed distribution. Reports end-to-end
 * p50/p95/p99, how often the hedge fired, and how often the on-box judge had to decide.
 *
 *   npm run bench:latency -- [runs] [medianMs] [tailShare] [tailMs]
 *   default: 400 runs, median 650 ms, 12% of calls in a 1.5–4 s tail
 */
import type { DecisionApiRequest } from '../types/index.js';
import { settingsSchema } from '../types/enterprise.js';
import { createJudge } from '../layer-4-decision-judge/index.js';
import { buildKeenGraph, simulate } from '../pipeline.js';
import { warmNlp } from '../shared/nlp.js';

const [runs = 400, median = 650, tailShare = 0.12, tailMs = 4000] = process.argv.slice(2).map(Number);
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;
function providerDelay() {
  if (Math.random() < tailShare) return 1500 + Math.random() * (tailMs - 1500);
  // Log-normal body around the median.
  const gaussian = Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
  return median * Math.exp(0.35 * gaussian);
}
let calls = 0;
const transport = async (_url: string | URL | Request, init?: RequestInit) => {
  calls += 1;
  const request = JSON.parse(String(init?.body)) as DecisionApiRequest;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, providerDelay());
    init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
  });
  return Response.json({ model: 'gemini-decision-1', usage: { total_input_tokens: 1200, total_output_tokens: 0 },
    answers: Object.fromEntries(Object.entries(request.questions).map(([id, question]) => {
      if (question.type === 'noul') return [id, { type: 'noul', confidence: 0.95, noul: ['relevant', 'complete', 'answer_tone_fit', 'answer_empathy'].includes(id) || /^sentence_/.test(id) ? 0.92 : 0.03 }];
      const options = Object.keys(question.criteria);
      const choice = options.includes('CLEAR') ? 'CLEAR' : options.includes('NONE') ? 'NONE' : options.includes('MET') ? 'MET' : options[0]!;
      return [id, { type: 'choice', choice, confidence: 0.95, probabilities: Object.fromEntries(options.map(option => [option, option === choice ? 1 : 0])) }];
    })) });
};

warmNlp();
const judge = createJudge('bench-key', 'gemini-decision-1', transport as typeof fetch,
  { requestsPerMinute: 100_000, inputTokensPerMinute: 1_000_000_000, liveConcurrency: 128, backgroundConcurrency: 4 });
const graph = buildKeenGraph({ judge, modelVersion: 'gemini-decision-1', singlePass: true });
const settings = settingsSchema.parse({ maxRetries: 1, evaluationTimeoutMs: 4000 });
const samples = [
  { question: 'this is so frustrating ? how to raise a ticket. i want to escalate', answer: 'Sorry for the trouble. Open the Help Portal, choose New ticket and select Escalate.' },
  { question: 'How many days of parental leave do new fathers get?', answer: 'New fathers get 4 weeks of paid parental leave under the Parental Leave Policy.' },
  { question: 'My VPN keeps disconnecting. How do I fix it?', answer: 'Update the VPN client, then sign out and back in; if it persists, raise an IT ticket.' },
  { question: 'Who approves vendor invoices over budget?', answer: 'The Finance Controller approves vendor invoices that exceed the budget.' },
];
const totals: number[] = [];
const sources: Record<string, number> = {};
let hedged = 0;
const started = performance.now();
for (let index = 0; index < runs; index++) {
  const sample = samples[index % samples.length]!;
  const t0 = performance.now();
  const result = await simulate(graph, sample, settings, []);
  totals.push(performance.now() - t0);
  const source = result.decisionSource ?? 'UNKNOWN';
  sources[source] = (sources[source] ?? 0) + 1;
  if (result.modelUsage?.some(usage => usage.operator.endsWith('_hedged'))) hedged += 1;
}
const report = {
  runs, providerMedianMs: median, providerTailShare: tailShare, providerTailMaxMs: tailMs, modelRequests: calls,
  endToEndMs: { p50: Math.round(percentile(totals, 0.5)), p95: Math.round(percentile(totals, 0.95)), p99: Math.round(percentile(totals, 0.99)),
    max: Math.round(Math.max(...totals)) },
  hedgedShare: Number((hedged / runs).toFixed(3)), decisionSources: sources, wallSeconds: Math.round((performance.now() - started) / 1000),
};
console.log(JSON.stringify(report, null, 2));
if (report.endToEndMs.p95 >= 1500) process.exitCode = 1;

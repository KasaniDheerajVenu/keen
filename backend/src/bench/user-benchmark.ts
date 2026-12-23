// Runs the user's reported cases through the full pipeline with the model unavailable, so every decision
// comes from the deterministic layers and the on-box judge (the path that produced the reported mistakes).
import { readFileSync } from 'node:fs';
import { settingsSchema } from '../types/enterprise.js';
import { buildKeenGraph, simulate } from '../pipeline.js';

type Case = { id: string; area?: string; question: string; answer: string; expected: 'RESOLVE' | 'RETRY' | 'ESCALATE'; mood?: string; modelOnly?: boolean };
const file = process.argv.find(arg => arg.endsWith('.json')) ?? 'user-benchmark.json';
const cases: Case[] = JSON.parse(readFileSync(new URL('../../fixtures/' + file, import.meta.url), 'utf8'));
const settings = settingsSchema.parse({});
const graph = buildKeenGraph({ modelVersion: 'unavailable', judge: async () => ({ ok: false, failure: 'RATE_LIMITED', model: 'gemini-decision-1', invoked: false }) as never });
const verbose = process.argv.includes('--all');
let correct = 0;
const wrong: string[] = [];
for (const item of cases.filter(entry => !entry.modelOnly)) {
  const result = await simulate(graph, { question: item.question, answer: item.answer, requester: { userId: 'emp_1', name: 'Asha' } } as never, settings, []);
  const ok = result.decision === item.expected && (!item.mood || result.userMood === item.mood);
  if (ok) correct++; else wrong.push(item.id);
  if (!ok || verbose) console.log(`${ok ? 'ok ' : 'BAD'} ${item.id.padEnd(5)} expected ${item.expected.padEnd(8)} got ${result.decision.padEnd(8)}${item.mood && result.userMood !== item.mood ? ' (mood ' + result.userMood + ' want ' + item.mood + ')' : ''} ${String(Math.round((result.confidence ?? 0) * 100)).padStart(3)}% ` +
    `${result.decisionSource ?? ''} [${result.reasonCodes.slice(0, 2).join(',')}] mood=${result.userMood ?? '-'} | ${item.question.slice(0, 60)}`);
}
const counted = cases.filter(entry => !entry.modelOnly).length;
console.log(`\n${correct}/${counted} correct (${Math.round(correct / counted * 100)}%)`, wrong.length ? 'wrong: ' + wrong.join(' ') : '');

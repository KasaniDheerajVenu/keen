// Renders exactly what KEEN sends to the Decision model for one example turn, into docs/DECISION_PROMPT.md.
// Usage: npx tsx src/bench/render-prompt.ts ["question"] ["answer"]
import { writeFileSync } from 'node:fs';
import { buildRequest } from '../layer-4-decision-judge/index.js';
import { protocolVersion } from '../layer-4-decision-judge/protocol.js';
import { execute as enrich } from '../layer-3-context-enrichment/index.js';
import { settingsSchema } from '../types/enterprise.js';

const question = process.argv[2] ?? 'How do I create and delete a workspace booking?';
const answer = process.argv[3] ?? 'Open the Workspace app, pick a desk and a date, and click Book.';
const requester = { identified: true, name: 'Asha', role: 'Engineer', department: 'IT' };
const enrichment = await enrich({ question, answer, evidence: [], conversationHistory: [] } as never);
const request = buildRequest({ data: { question, answer, requester: { userId: 'emp_1', ...requester } }, settings: settingsSchema.parse({}),
  departments: [], requester } as never, enrichment, process.env.GEMINI_DECISION_MODEL ?? 'gemini-decision-1');
const questions = Object.entries(request.questions as Record<string, { type: string; instructions: string; criteria?: Record<string, string> }>);
const tokens = Math.round((request.input.length + JSON.stringify(request.questions).length) / 4);
const lines = [
  `# KEEN decision-model prompt (${protocolVersion})`, '',
  'This is exactly what KEEN sends to the Decision model for one interaction, rendered by `npx tsx src/bench/render-prompt.ts` in `backend`. ' +
  'Sources: `backend/src/layer-4-decision-judge/protocol.ts` (protocol and key instructions) and `index.ts` (`buildRequest`).', '',
  `Example turn: **${question}** / *${answer}*. About ${tokens.toLocaleString('en')} input tokens and ${questions.length} checks.`, '',
  'The model never chooses RESOLVE, RETRY or ESCALATE. The contract compiler (L5) turns its calibrated answers into the decision.', '',
  '## 1. `input`', '', '```text', request.input, '```', '', `## 2. \`questions\` (${questions.length})`, '',
  ...questions.flatMap(([id, item]) => [`### ${id} (${item.type})`, '', item.instructions, '',
    ...(item.criteria ? Object.entries(item.criteria).map(([key, text]) => `- **${key}**: ${text}`) : []), '']),
];
writeFileSync(new URL('../../../docs/DECISION_PROMPT.md', import.meta.url), lines.join('\n'));
console.log(`Wrote docs/DECISION_PROMPT.md (${questions.length} checks, ~${tokens} tokens)`);

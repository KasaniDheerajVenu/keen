
import assert from 'node:assert/strict';
import { execute } from './index.js';

const cases = [
  { question: 'Explain the training and security policies in a table.', topics: ['training policy', 'security policy'], format: 'TABLE' },
  { question: 'Explain the health and safety policy.', compound: false },
  { question: 'Describe the research and development procedures.', compound: false },
  { question: 'Explain the health and safety and physical security policies.',
    topics: ['health and safety policy', 'physical security policy'] },
  { question: 'When is enrollment? How do I apply?', topics: ['When is enrollment', 'How do I apply'] },
  { question: 'What do bullet points mean?', compound: false },
  { question: 'Summarize the policy under 20 words.', format: 'SHORTER_SUMMARY', constraint: 'under 20 words' },
] as const;

for (const item of cases) {
  const result = await execute({ question: item.question, answer: '' });
  if ('topics' in item) {
    assert.deepEqual(result.candidateTopics, item.topics);
    assert(result.isCompoundQuestion);
  } else {
    assert.equal(result.isCompoundQuestion, false);
  }
  assert.equal(result.requestedFormat, 'format' in item ? item.format : null);
  if ('constraint' in item) assert(result.candidateClauses.some(clause => clause.label === item.constraint));
}

const history = [{ role: 'user' as const, text: 'Earlier question' }];
const evidence = [{ text: ' A    B\r\n C ', reference: 'source-1' }];
const input = { question: ' Explain cafe\u0301 policy:\r\n- Preserve this line ', answer: 'fixture',
  conversationHistory: history, sourceContext: evidence };
const enriched = await execute(input);
assert.equal(enriched.normalizedQuestion, 'Explain café policy:\n- Preserve this line');
assert.deepEqual(enriched.history, history);
assert.deepEqual(enriched.evidence, [{ text: 'A    B\n C', reference: 'source-1' }]);
assert.equal(evidence[0]!.text, ' A    B\r\n C ');
assert.notEqual(enriched.history, history);
assert.notEqual(enriched.evidence, evidence);
console.log('L3 fixtures passed (' + (cases.length + 1) + '/' + (cases.length + 1) + '). No service configuration required.');

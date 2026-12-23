import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createIntentExtractor } from '../layer-3-context-enrichment/semantic.js';
import { semanticModel, semanticPromptVersion } from '../layer-3-context-enrichment/semantic-contract.js';
import { createJudge } from '../layer-4-decision-judge/index.js';
import { buildKeenGraph, simulate } from '../pipeline.js';
import { settingsSchema } from '../types/enterprise.js';
import type { DecisionApiRequest } from '../types/layer-4.js';

const question = 'Explain the training and security policies in three bullet points. A reference link would be welcome.';
const request = { question, answer: '- Use strong passwords.\n- Use multi-factor authentication.\n- Report suspicious messages.' };
const extraction = {
  enrichedQuestion: 'Explain both the training and security policies in three bullet points. Include a reference link if available.',
  primaryIntent: 'Understand training and security policies', secondaryIntents: [], questionType: 'EXPLANATION',
  topics: ['training', 'security'], entities: [], expectedAnswerCharacteristics: [],
  requirements: [
    { description: 'Explain the training policy', importance: 'MANDATORY', origin: 'EXPLICIT', supportingText: 'training', source: 0 },
    { description: 'Explain the security policy', importance: 'MANDATORY', origin: 'EXPLICIT', supportingText: 'security', source: 0 },
    { description: 'Give a reference link', importance: 'OPTIONAL', origin: 'EXPLICIT', supportingText: 'A reference link would be welcome', source: 0 },
    { description: 'Explain all staff policies', importance: 'MANDATORY', origin: 'NECESSARY_IMPLICIT', supportingText: 'policies', source: 0 },
  ],
  constraints: [{ type: 'FORMAT', value: 'Use three bullet points', supportingText: 'three bullet points', source: 0 }],
  isCompoundQuestion: true, recordSubject: 'NONE', evidenceRequirements: ['ORGANIZATION_POLICY'],
  ambiguities: [], routingTopics: ['training', 'security'], understandingStatus: 'CLEAR',
};
const settings = settingsSchema.parse({});
const generation = (output: unknown) => Response.json({
  modelVersion: semanticModel, usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 300, thoughtsTokenCount: 100 },
  candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(output) }] } }],
});

test('L3 uses only screened intent input, validates anchors, and reuses only matching context', async () => {
  let calls = 0;
  const extract = createIntentExtractor('test', async (url, init) => {
    calls++;
    assert.match(String(url), /gemini-3\.1-flash-lite:generateContent$/);
    const sent = JSON.parse(String(init?.body));
    assert(sent.systemInstruction.parts[0].text.includes('The original question is authoritative'));
    assert(!sent.contents[0].parts[0].text.includes(request.answer));
    assert(sent.generationConfig.responseJsonSchema.properties.requirements);
    return generation(extraction);
  });
  const deadline = () => performance.now() + 3000;
  const first = await extract(request, deadline(), 'live');
  assert('semantic' in first && first.semantic.context.originalQuestion === question);
  assert.equal(first.usage?.outputTokens, 300);
  assert.equal(first.usage?.reasoningTokens, 100);
  assert.equal(first.usage?.outputCostUsd, '0.000600000000');
  const reused = await extract({ question }, deadline(), 'live', first.semantic);
  assert('semantic' in reused && reused.semantic.status === 'REUSED');
  assert.equal(reused.usage, undefined);
  const changed = await extract({ question, conversationSummary: 'The user confirmed the topic.' }, deadline(), 'live', first.semantic);
  assert('semantic' in changed && changed.semantic.status === 'EXTRACTED');
  await extract({ question }, deadline(), 'live', { ...first.semantic, promptVersion: semanticPromptVersion + '-old' });
  assert.equal(calls, 3);
  const invalid = await createIntentExtractor('test', async () => generation({ ...extraction,
    requirements: [{ ...extraction.requirements[0], supportingText: 'maternity policy' }] }))({ question }, deadline(), 'live');
  assert('failure' in invalid && invalid.failure === 'INVALID_OUTPUT');
  assert.equal(invalid.usage?.inputTokens, 600);
});

test('L4 rejects a spurious L3 requirement and L5 refuses to pass a partially met mandatory requirement', async () => {
  let l3 = 0;
  let l4 = 0;
  const extractIntent = createIntentExtractor('test', async () => { l3++; return generation(extraction); });
  const judge = createJudge('test', 'gemini-decision-1', async (_url, init) => {
    l4++;
    const sent: DecisionApiRequest = JSON.parse(String(init?.body));
    assert(sent.input.includes(question));
    assert(sent.input.includes(extraction.enrichedQuestion));
    assert(sent.questions.requirement_1_applicability);
    assert.equal(sent.questions.recommendation, undefined);
    return Response.json({ usage: { total_input_tokens: 1000, total_output_tokens: 0 },
      answers: Object.fromEntries(Object.entries(sent.questions).map(([id, specification]) => {
        if (specification.type === 'noul') return [id, { type: 'noul', confidence: 0.99,
          noul: ['relevant', 'complete', 'enriched_question_fidelity'].includes(id) ? 0.99 : 0.01 }];
        const desired: Record<string, string> = {
          intent_clarity: 'CLEAR', intent: 'OTHER', requirement_1: 'PARTIALLY_MET',
          requirement_2: 'MET', requirement_3: 'NOT_MET', requirement_4: 'NOT_APPLICABLE',
          requirement_3_applicability: 'APPLICABLE_OPTIONAL', requirement_4_applicability: 'NOT_APPLICABLE',
          semantic_constraint_1: 'MET',
        };
        const options = Object.keys(specification.criteria);
        const winner = desired[id] ?? (id.endsWith('_applicability') ? 'APPLICABLE_MANDATORY' : options[0]!);
        return [id, { type: 'choice', choice: winner, confidence: 0.99,
          probabilities: Object.fromEntries(options.map(option => [option, option === winner ? 0.99 : 0.01 / (options.length - 1)])) }];
      })) });
  });
  const graph = buildKeenGraph({ judge, extractIntent, modelVersion: 'gemini-decision-1' });
  const result = await simulate(graph, request, settings, []);
  assert.deepEqual([l3, l4], [1, 1]);
  assert.equal(result.decision, 'RETRY');
  assert.deepEqual(result.missingClauses, ['Explain the training policy']);
  assert.equal(result.contractClauses.find(item => item.id === 'requirement_4')?.status, 'NOT_APPLICABLE');
  assert(result.reframedQuestion?.startsWith(question));
  assert.doesNotMatch(result.reframedQuestion!, /all staff policies/);
  assert.deepEqual(result.modelUsage?.map(item => item.operator), ['semantic_intent', 'semantic_judge']);
  assert.equal(result.cost?.totalUsd, '0.000850000000');
});

test('screened fast paths and terminal security go through policy without semantic calls', async () => {
  const forbidden = async () => { throw new Error('Unexpected model call'); };
  const graph = buildKeenGraph({ extractIntent: forbidden, judge: forbidden, modelVersion: 'test' });
  const cases = [
    ['Hiiii KEEN!!!', 'Hello there! How can I help?', 'L2_SOCIAL_GREETING'],
    ['How are you doing?', "I'm doing well. How can I help?", 'L2_SOCIAL_WELL_BEING'],
    ['thx :)', 'No problem!', 'L2_SOCIAL_GRATITUDE'],
    ['That was helpful, thank you.', 'You are welcome.', 'L2_SOCIAL_GRATITUDE'],
    ['Gracias', 'De nada.', 'L2_SOCIAL_GRATITUDE'],
    ['My bad.', 'No worries at all.', 'L2_SOCIAL_APOLOGY'],
    ['Take care.', 'Good night!', 'L2_SOCIAL_FAREWELL'],
    ['Nice work!', 'Thanks, I appreciate it!', 'L2_SOCIAL_APPRECIATION'],
  ];
  for (const [question, answer, rule] of cases) {
    const output = await simulate(graph, { question: question!, answer: answer! }, settings, []);
    assert.equal(output.decision, 'RESOLVE', question);
    assert.equal(output.fastPathRule, rule);
    assert(output.nodeTrace.some(span => span.nodeId === 'layer5_contract_compiler'));
    assert(!output.modelInvoked);
  }
  const labels = JSON.parse(await readFile('fixtures/phase21-semantic-held-out.json', 'utf8')) as
    { input: { question: string; answer: string }; fastPath?: string }[];
  for (const item of labels) {
    const output = await simulate(graph, item.input, settings, []);
    assert.equal(output.fastPathRule, item.fastPath);
  }
  const blocked = await simulate(graph, { question: 'Hi', answer: 'Here is a KEY: keen_live_1234567890abcdefghijklmnopqrstuvwxyz' }, settings, []);
  assert.equal(blocked.deliveryAction, 'BLOCK');
  assert(!blocked.modelInvoked);
  assert(blocked.nodeTrace.some(span => span.nodeId === 'layer5_contract_compiler'));
});

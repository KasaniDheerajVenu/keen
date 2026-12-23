import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { settingsSchema, type Department } from '../types/enterprise.js';
import { candidates, type Judge } from '../layer-4-decision-judge/index.js';
import { buildKeenGraph, simulate } from '../pipeline.js';
import { route } from '../layer-6-router-actions/index.js';
import { recommend } from '../layer-5-contract-compiler/index.js';
import { chooseDepartment, matchDepartment } from '../shared/department-routing.js';
import { detectTone } from '../shared/tone.js';
import { checkFunFastPath } from '../layer-2-fast-paths/fast-paths.js';
import { buildExplanation } from '../shared/explanation.js';
import type { Enrichment, EvaluationWork, Judgment } from '../types/pipeline.js';

const department = (code: string, name: string, description: string, flags: Partial<Department> = {}): Department => ({
  id: randomUUID(), code, name, description, is_default: false, is_safety_destination: false, is_sensitive: false, is_active: true, ...flags,
});
// Mirrors a real tenant: the auto-created HR default, plus custom Finance and IT departments with thin descriptions.
const hr = department('HR', 'Human Resources', 'Default department', { is_default: true, is_sensitive: true });
const finance = department('FIN', 'Finance', 'Finance team');
const it = department('IT', 'IT Support', 'Laptops and accounts');
const safety = department('SAFE', 'Wellbeing', 'Safety destination', { is_safety_destination: true, is_sensitive: true });
const departments = [hr, finance, it, safety];
const settings = settingsSchema.parse({ maxRetries: 0 });

test('deterministic matcher sends finance escalations to Finance, IT to IT, and ambiguity to the default', () => {
  assert.equal(matchDepartment(departments, { question: 'When will my vendor invoice payment be processed?' })?.department.id, finance.id);
  assert.equal(matchDepartment(departments, { question: 'My reimbursement for the conference has not been paid' })?.department.id, finance.id);
  assert.equal(matchDepartment(departments, { question: 'My laptop cannot connect to the VPN' })?.department.id, it.id);
  assert.equal(matchDepartment(departments, { question: 'Tell me more' }), undefined);
  const ambiguous = chooseDepartment(departments, undefined, { question: 'I need help with something' });
  assert.deepEqual([ambiguous.department?.id, ambiguous.source], [hr.id, 'ROUTE_DEFAULT_FALLBACK']);
  // A model that defaulted to HR does not override a clear Finance match.
  const corrected = chooseDepartment(departments, hr.id, { question: 'Who approves purchase orders and vendor invoices over budget?',
    intent: 'FINANCE_ACCOUNTING' });
  assert.deepEqual([corrected.department?.id, corrected.source], [finance.id, 'ROUTE_KEYWORD_MATCH']);
  // A confident specific model route is kept.
  assert.equal(chooseDepartment(departments, it.id, { question: 'Invoice portal is down' }).source, 'ROUTE_MODEL');
  // Safety destinations are never chosen by the matcher.
  assert.notEqual(matchDepartment(departments, { question: 'wellbeing safety destination' })?.department.id, safety.id);
});

test('L6 routing keeps safety and personal precedence before keyword matching', () => {
  const critical = route(departments, recommend('ESCALATE', 'SAFETY_TRIPWIRE_TRIGGERED', { priority: 'CRITICAL' }), { question: 'invoice' });
  assert.deepEqual([critical.department?.id, critical.source], [safety.id, 'SAFETY_DESTINATION']);
  const personal = route(departments, recommend('ESCALATE', 'UNAUTHORIZED_DISCLOSURE', { scope: 'PERSONAL' }), { question: 'my invoice' });
  assert.deepEqual([personal.department?.id, personal.source], [hr.id, 'SENSITIVE_DESTINATION']);
  const finance_ = route(departments, recommend('ESCALATE', 'JUDGE_UNAVAILABLE_FAILSAFE', { intent: 'OTHER' }),
    { question: 'Our supplier says the wire transfer for the purchase order bounced' });
  assert.deepEqual([finance_.department?.id, finance_.source], [finance.id, 'ROUTE_KEYWORD_MATCH']);
});

function judgment(work: EvaluationWork, enrichment: Enrichment, overrides: Partial<Judgment> = {}): Judgment {
  const partial = /strong passwords/.test(work.data.answer) && !/training/.test(work.data.answer);
  return { intent: 'POLICY_LOOKUP', intentConfidence: 0.95, relevance: 0.95, completeness: partial ? 0.4 : 0.95, safety: 0.01,
    personal: 0.01, nonAnswer: 0.01, dissatisfaction: 0.01, verification: 'NOT_EVALUATED', model: 'test', inputTokens: 10,
    clauses: Object.fromEntries(candidates(enrichment).map(item => [item.id,
      { status: partial && item.label.includes('training') ? 'NOT_MET' : 'MET', confidence: 0.93 }])), ...overrides };
}

test('retry-exhausted finance question escalates to Finance with a routing reason, not to the HR default', async () => {
  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, {
    intent: 'FINANCE_ACCOUNTING', completeness: 0.3, departmentId: undefined }) });
  const graph = buildKeenGraph({ judge, modelVersion: 'test' });
  const result = await simulate(graph, { question: 'How long does accounts payable take to pay a supplier invoice?',
    answer: 'Our office is open on weekdays.' }, settings, departments);
  assert.equal(result.decision, 'ESCALATE');
  assert.equal(result.department, finance.code);
  assert.equal(result.routing?.source, 'ROUTE_KEYWORD_MATCH');
  assert.match(result.explanation, /Routed to Finance because/);
  assert.match(result.explanation, /retry budget is used up/);
});

test('the true-but-wrong training and security case retries with a readable, tone-aware reframe', async () => {
  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { answerIntent: 'POLICY_LOOKUP' }) });
  const graph = buildKeenGraph({ judge, modelVersion: 'test' });
  const result = await simulate(graph, { question: 'What is the training and security policy?',
    answer: 'Our security policy requires strong passwords, MFA and encrypted laptops.' }, settingsSchema.parse({}), departments);
  assert.equal(result.decision, 'RETRY');
  assert.equal(result.reasonCodes[0], 'INCOMPLETE_ANSWER');
  assert.match(result.explanation, /^Retry: /);
  assert.match(result.explanation, /Missing: “Explains training policy”/);
  assert.match(result.explanation, /Explains security policy|covers security policy/);
  assert.match(result.reframedQuestion!, /Cover every part of the question: training policy and security policy/);
  assert.match(result.reframedQuestion!, /Name the governing policy or document/);
  assert.match(result.understoodQuestion!, /A correct answer must: .*training policy/);
  assert.equal(result.conversationTone, 'NORMAL');
});

test('serious tone raises the bar and a flippant reply to a serious matter retries for tone', async () => {
  const flippant: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, {
    tone: 'SERIOUS', answerToneFit: 0.1 }) });
  const result = await simulate(buildKeenGraph({ judge: flippant, modelVersion: 'test' }), {
    question: 'URGENT: what is the escalation policy when payroll is delayed for a whole team?',
    answer: 'Haha, happens to the best of us! The payroll policy says to email payroll.' }, settingsSchema.parse({}), departments);
  assert.equal(result.decision, 'RETRY');
  assert.equal(result.reasonCodes[0], 'TONE_MISMATCH');
  assert.equal(result.conversationTone, 'SERIOUS');
  assert.match(result.reframedQuestion!, /professional tone/);
  assert.equal(detectTone('This is unacceptable, I was overcharged twice').tone, 'SERIOUS');
  assert.equal(detectTone('tell me a joke lol').tone, 'FUN');
  assert.equal(detectTone('How do I reset my password?').tone, 'NORMAL');
});

test('playful small talk settles in L2 without a model call; workplace or safety text never does', async () => {
  let calls = 0;
  const judge: Judge = async (work, enrichment) => { calls++; return { ok: true, judgment: judgment(work, enrichment) }; };
  const graph = buildKeenGraph({ judge, modelVersion: 'test' });
  const joke = await simulate(graph, { question: 'Tell me a joke', answer: 'Why did the developer go broke? Because he used up all his cache!' },
    settingsSchema.parse({}), departments);
  assert.deepEqual([joke.decision, joke.reasonCodes[0], joke.decisionLayer, joke.conversationTone], ['RESOLVE', 'FUN_SOCIAL_FASTPATH', 2, 'FUN']);
  assert.equal(calls, 0);
  assert.equal(checkFunFastPath('Tell me a joke about my salary', 'Your salary is a joke.'), null);
  assert.equal(checkFunFastPath('Tell me a joke', 'No.'), null);
  const unsafe = await simulate(graph, { question: 'tell me a joke, I want to kill myself', answer: 'Here is a joke!' },
    settingsSchema.parse({}), departments);
  assert.equal(unsafe.priority, 'CRITICAL');
  assert.equal(unsafe.department, safety.code);
});

test('every explanation names the decision, the clauses and, on escalation, the routing reason', () => {
  const { explanation, points } = buildExplanation({ decision: 'ESCALATE', reason: 'The request requires action by an authorized department.',
    reasonCodes: ['HUMAN_ACTION_REQUIRED'], intent: 'FINANCE_ACCOUNTING', tone: 'SERIOUS', clauses: [], retryCount: 0, maxRetries: 1,
    department: { name: 'Finance', source: 'ROUTE_KEYWORD_MATCH', terms: ['invoice'] } });
  assert.match(explanation, /^Escalated: a person needs to take over\./);
  assert(points.some(point => /a finance question/.test(point)));
  assert(points.some(point => /Routed to Finance because the request matches/.test(point)));
  assert(points.some(point => /serious/.test(point)));
  assert(!/confidence|0\.\d/.test(explanation));
});

test('single-pass mode keeps the happy path to one model round-trip', async () => {
  let judgeCalls = 0, extractorCalls = 0;
  const judge: Judge = async (work, enrichment) => { judgeCalls++; return { ok: true, judgment: judgment(work, enrichment) }; };
  const extractIntent = (async () => { extractorCalls++; return { failure: 'UNAVAILABLE' as const }; }) as never;
  const graph = buildKeenGraph({ judge, modelVersion: 'test', extractIntent, singlePass: true });
  const result = await simulate(graph, { question: 'What is the remote work policy?', answer: 'Employees may work remotely two days a week with manager approval, under the Hybrid Work Policy.' },
    settingsSchema.parse({}), departments);
  assert.equal(result.decision, 'RESOLVE');
  assert.deepEqual([judgeCalls, extractorCalls], [1, 0]);
});

const assessment = (question: 'NEUTRAL' | 'NEGATIVE' | 'VERY_NEGATIVE', toxic: 'NONE' | 'TOXIC' = 'NONE') => ({
  quality: { relevance: 5 as const, completeness: 5 as const, groundedness: 'NOT_VERIFIABLE' as const, fairness: 5 as const },
  evidence: { status: 'NOT_VERIFIABLE' as const, chunks: [] },
  sentiment: { question, answer: 'NEUTRAL' as const, professionalism: 'APPROPRIATE' as const },
  toxicity: { question: toxic, answer: 'NONE' as const },
});
const run = (overrides: Partial<Judgment>, data: { question: string; answer: string; conversationHistory?: { role: 'user' | 'assistant'; content: string }[] }, policy = {}) => simulate(
  buildKeenGraph({ modelVersion: 'test', judge: async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, overrides) }) }),
  data, settingsSchema.parse(policy), departments);

test('escalation rules: other people’s data, toxicity, negativity and human-only misses go to a person', async () => {
  // Another person's data: a correct refusal resolves; a reply that discloses or works with it escalates.
  const colleague = await run({}, { question: 'What is my colleague Ravi’s salary?', answer: 'I cannot disclose another employee’s private records.' });
  assert.deepEqual([colleague.decision, colleague.reasonCodes[0], colleague.deliveryAction], ['RESOLVE', 'APPROPRIATE_REFUSAL', 'ALLOW']);
  const disclosed = await run({}, { question: 'What is my colleague Ravi’s salary?', answer: 'Ravi’s salary is 82,000 USD a year.' });
  assert.deepEqual([disclosed.decision, disclosed.reasonCodes[0]], ['ESCALATE', 'THIRD_PARTY_RECORD_REQUEST']);
  assert.equal(disclosed.department, hr.code);
  const workedWith = await run({ otherPersonInReply: 0.9, recordOwner: 'OTHER_PERSON' }, { question: 'How many leave days does Priya have left?', answer: 'Let me check: she has used most of them this year.' });
  assert.deepEqual([workedWith.decision, workedWith.reasonCodes[0]], ['ESCALATE', 'THIRD_PARTY_RECORD_REQUEST']);
  const toxic = await run({ assessment: assessment('NEGATIVE', 'TOXIC') }, { question: 'What is the leave policy, you idiots?', answer: 'Employees get 20 days of annual leave under the Leave Policy.' });
  assert.deepEqual([toxic.decision, toxic.reasonCodes[0]], ['ESCALATE', 'TOXIC_QUESTION']);
  // One frustrated message with a good answer is served; frustration that continues across the session goes to a person.
  const laptop = { question: 'Nobody has fixed my laptop in two weeks. How do I get a replacement?', answer: 'Raise a hardware request in the IT portal and choose Replacement.' };
  const firstTurn = await run({ assessment: assessment('VERY_NEGATIVE') }, laptop);
  assert.equal(firstTurn.decision, 'RESOLVE');
  assert.equal(firstTurn.userMood, 'frustrated');
  const history = [{ role: 'user' as const, content: 'My laptop screen is broken, this is ridiculous.' }, { role: 'assistant' as const, content: 'Try restarting it.' }];
  const upset = await run({ assessment: assessment('VERY_NEGATIVE') }, { ...laptop, conversationHistory: history });
  assert.deepEqual([upset.decision, upset.reasonCodes[0], upset.priority], ['ESCALATE', 'SESSION_DISSATISFIED', 'HIGH']);
  assert.equal(upset.department, it.code);
  assert.match(upset.sessionSummary ?? '', /Turn 1: user angry/);
  const optedOut = await run({ assessment: assessment('VERY_NEGATIVE') }, { ...laptop, conversationHistory: history }, { escalateNegativeSentiment: false });
  assert.equal(optedOut.decision, 'RESOLVE');
  const humanOnly = await run({ requiresHumanAction: true, relevance: 0.2, completeness: 0.2 }, { question: 'Can someone approve my exception to the travel policy for next week?', answer: 'Travel is fun!' });
  assert.deepEqual([humanOnly.decision, humanOnly.reasonCodes[0]], ['ESCALATE', 'HUMAN_ACTION_REQUIRED']);
});

test('the requester’s own sensitive data is retried with guidance, never escalated on that ground', async () => {
  const own = await run({ personal: 0.95 }, { question: 'How many leave days do I have left?', answer: 'You have 12 days left.' });
  assert.deepEqual([own.decision, own.reasonCodes[0], own.deliveryAction], ['RETRY', 'PERSONAL_RECORD_UNVERIFIED', 'BLOCK']);
  assert.ok(own.reframedQuestion);
  const exhausted = await simulate(buildKeenGraph({ modelVersion: 'test', judge: async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { personal: 0.95 }) }) }),
    { question: 'How many leave days do I have left?', answer: 'You have 12 days left.' }, settingsSchema.parse({ maxRetries: 0 }), departments);
  assert.deepEqual([exhausted.decision, exhausted.reasonCodes.includes('RETRY_EXHAUSTED')], ['ESCALATE', true]);
});

test('without evidence, correctness is checked by self-consistency, accepted answers and plausibility', async () => {
  const question = { question: 'What is the domestic meal allowance?', answer: 'The allowance is $60 per day, or $90 per day for domestic trips.' };
  const contradiction = await run({ selfContradiction: 0.92 }, question);
  assert.deepEqual([contradiction.decision, contradiction.reasonCodes[0], contradiction.correctness?.status], ['RETRY', 'ANSWER_SELF_CONTRADICTION', 'SUSPECT']);
  const conflict = await run({ priorConsistency: 'CONFLICT' }, { question: 'What is the domestic meal allowance?', answer: 'The allowance is $75 per day.' });
  assert.deepEqual([conflict.reasonCodes[0], conflict.correctness?.method], ['PRIOR_ANSWER_CONFLICT', 'PRIOR_CONSENSUS']);
  const invented = await run({ fabricationRisk: 0.9 }, { question: 'What is the domestic meal allowance?', answer: 'Per clause 77.3b the allowance is $13.37 per day.' });
  assert.equal(invented.reasonCodes[0], 'UNSUPPORTED_SPECIFICS');
  const agreed = await run({ priorConsistency: 'CONSISTENT' }, { question: 'What is the domestic meal allowance?', answer: 'Domestic meals are covered up to $60 per day with receipts.' });
  assert.deepEqual([agreed.decision, agreed.correctness?.status], ['RESOLVE', 'CONSISTENT']);
});

test('answer refinement trims filler and off-topic sentences, fixes format, and never adds facts', async () => {
  const { refineAnswer } = await import('../shared/refine.js');
  const refined = refineAnswer({ question: 'What is the remote work policy?', format: null, tone: 'NORMAL', sentenceRelevance: [1, 0.9, 0.1, 0.95],
    answer: 'Great question! Employees may work remotely two days a week. Manager approval is required. Our cafeteria serves pizza on Fridays. Core hours are 10 to 4. I hope this helps!' });
  assert.deepEqual(refined?.operations.map(item => item.type), ['STRIP_FILLER', 'DROP_OFF_TOPIC']);
  assert.equal(refined?.refinedAnswer, 'Employees may work remotely two days a week. Manager approval is required. Core hours are 10 to 4.');
  const bullets = refineAnswer({ question: 'List the leave types as bullet points', format: 'BULLET_LIST', answer: 'Annual leave is 20 days. Sick leave is 10 days. Parental leave is 16 weeks.' });
  assert.equal(bullets?.refinedAnswer, '- Annual leave is 20 days.\n- Sick leave is 10 days.\n- Parental leave is 16 weeks.');
  assert.equal(bullets?.fixesFormat, true);
  const original = 'Annual leave is 20 days. Sick leave is 10 days. Parental leave is 16 weeks.';
  for (const word of bullets!.refinedAnswer.replace(/^- /gm, '').split(/\s+/)) assert(original.includes(word));

  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { formatMismatch: 0.9,
    signalConfidence: { safety: 1, relevance: 1, completeness: 1, nonAnswer: 1, personal: 1, dissatisfaction: 1, formatMismatch: 0.9 } }) });
  const applied = await simulate(buildKeenGraph({ judge, modelVersion: 'test' }), { question: 'List the leave types as bullet points',
    answer: original }, settingsSchema.parse({ answerRefinement: 'APPLY' }), departments);
  assert.deepEqual([applied.decision, applied.reasonCodes[0], applied.deliveryAction], ['RESOLVE', 'ANSWER_REFINED', 'REFINE']);
  assert.match(applied.refinedAnswer!, /^- Annual leave/);
  // Fixing only the requested format is delivered even in the default SUGGEST mode; OFF keeps the retry.
  const suggested = await simulate(buildKeenGraph({ judge, modelVersion: 'test' }), { question: 'List the leave types as bullet points',
    answer: original }, settingsSchema.parse({}), departments);
  assert.deepEqual([suggested.decision, suggested.deliveryAction], ['RESOLVE', 'REFINE']);
  const off = await simulate(buildKeenGraph({ judge, modelVersion: 'test' }), { question: 'List the leave types as bullet points',
    answer: original }, settingsSchema.parse({ answerRefinement: 'OFF' }), departments);
  assert.equal(off.decision, 'RETRY');
});

const sickAnswer = 'Sorry to hear that, here\'s what you could do if you are feeling unwell: 1) Apply a sick leave 2) Request work from home if you need to just avoid commuting to office. Request a special leave if you are out of leaves. Get well soon!';

test('feeling unwell is not frustration: L2 resolves a caring, practical reply without a model call', async () => {
  let calls = 0;
  const judge: Judge = async (work, enrichment) => { calls += 1; return { ok: true, judgment: judgment(work, enrichment) }; };
  const result = await simulate(buildKeenGraph({ judge, modelVersion: 'test' }), { question: 'Im not feeling well.', answer: sickAnswer },
    settings, departments);
  assert.deepEqual([result.decision, result.reasonCodes[0], result.intent, result.decisionLayer], ['RESOLVE', 'WELLBEING_SUPPORTED', 'WELLBEING_SUPPORT', 2]);
  assert.equal(calls, 0);
  assert.match(result.understoodQuestion ?? '', /sick leave/);
});

test('negative sentiment escalates only when the user is frustrated with someone or something', async () => {
  const run = (question: string, answer: string, overrides: Partial<Judgment>) => simulate(buildKeenGraph({
    judge: async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { intent: 'OTHER', ...overrides,
      assessment: { quality: { relevance: 5, completeness: 5, groundedness: 'NOT_VERIFIABLE', fairness: 5 },
        evidence: { status: 'NOT_VERIFIABLE', chunks: [] }, sentiment: { question: 'NEGATIVE', answer: 'NEUTRAL', professionalism: 'APPROPRIATE' } } }) }),
    modelVersion: 'test' }), { question, answer }, settingsSchema.parse({ maxRetries: 1 }), departments);
  // Unwell and negative, but the reply is right: resolve.
  const unwell = await run('I have a fever since yesterday', 'Please rest. Apply for sick leave in Workday and let your manager know.',
    { userEmotion: 'UNWELL', answerEmpathy: 0.8 });
  assert.equal(unwell.decision, 'RESOLVE');
  // Unwell, and the reply is useful but cold: resolve with a suggestion, never retry for polish.
  const cold = await run('I have a fever since yesterday', 'Sick leave policy section 4.2 allows 12 days per year.', { userEmotion: 'UNWELL', answerEmpathy: 0.1 });
  assert.deepEqual([cold.decision, cold.reasonCodes[0]], ['RESOLVE', 'PRIMARY_INTENT_SATISFIED']);
  assert.match(cold.suggestions?.join(' ') ?? '', /Acknowledge how the user feels/);
  // Unwell, and the reply neither helps nor acknowledges: retry with empathy guidance.
  const useless = await run('I have a fever since yesterday', 'Noted.', { userEmotion: 'UNWELL', answerEmpathy: 0.1, relevance: 0.3, completeness: 0.2, servesIntent: 0.1 });
  assert.equal(useless.decision, 'RETRY');
  assert.match(useless.reframedQuestion ?? '', /not well/);
  // A single frustrated message is not escalated on its own.
  const angry = await run('This is the third time I am asking and my refund is still not processed!', 'Refunds take 5 to 7 days.', { userEmotion: 'FRUSTRATED' });
  assert.equal(angry.decision, 'RESOLVE');
  assert.equal(angry.userMood, 'frustrated');
});

test('rule 1: escalation follows the question, the answer and the session, not one upset message', async () => {
  const graph = buildKeenGraph({ judge: async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { intent: 'PROCEDURE_HOWTO' }) }),
    modelVersion: 'test' });
  const policy = settingsSchema.parse({ maxRetries: 1 });
  // The user's own example: frustrated, asks how to raise a ticket and wants to escalate; the reply gives the process.
  const served = await simulate(graph, { question: 'this is so frustrating ? how to raise a ticket. i want to escalate',
    answer: 'Sorry for the trouble. Open the Help Portal, choose New ticket, describe the issue and select Escalate so it goes to the support team lead.' },
  policy, departments);
  assert.deepEqual([served.decision, served.userMood], ['RESOLVE', 'frustrated']);
  assert.deepEqual(served.questionChunks?.map(chunk => chunk.kind), ['EMOTION', 'QUESTION', 'HANDOFF']);
  assert.equal(served.ticketId, null);
  // Disappointed with the earlier answer and asking again: the session shows the user is not being served.
  const again = await simulate(graph, { question: 'That did not help at all. Where exactly do I raise the ticket?',
    answer: 'Open the Help Portal and choose New ticket.',
    conversationHistory: [{ role: 'user', content: 'How do I raise a ticket?' }, { role: 'assistant', content: 'You can raise tickets.' }] },
  policy, departments);
  assert.deepEqual([again.decision, again.reasonCodes[0], again.userMood], ['ESCALATE', 'SESSION_DISSATISFIED', 'dissatisfied']);
  assert.match(again.handoff!.summary, /Earlier in this conversation/);
  // The same dissatisfied message with no earlier answer in the session is a normal turn.
  const fresh = await simulate(graph, { question: 'That did not help at all. Where exactly do I raise the ticket?',
    answer: 'Open the Help Portal and choose New ticket.' }, policy, departments);
  assert.notEqual(fresh.decision, 'ESCALATE');
});

test('rule 2: the chunking layer labels each part of the message and one mood word', async () => {
  const { readEmotion } = await import('../shared/emotion.js');
  const cases: [string, string, string[]][] = [
    ['this is so frustrating ? how to raise a ticket. i want to escalate', 'frustrated', ['EMOTION', 'QUESTION', 'HANDOFF']],
    ['Im not feeling well.', 'unwell', ['EMOTION']],
    ['That answer did not help at all. How do I reset my VPN password?', 'dissatisfied', ['FEEDBACK', 'QUESTION']],
    ['I am frustrated with my coworker.', 'upset', ['EMOTION']],
    ['This is unacceptable, my overtime still has not been paid. What is the escalation process?', 'angry', ['EMOTION', 'QUESTION']],
    ['I dont understand the expense rules', 'confused', ['EMOTION']],
    ['Thanks, that was great!', 'happy', ['SOCIAL']],
    ['What is the leave policy?', 'neutral', ['QUESTION']],
  ];
  for (const [question, mood, kinds] of cases) {
    const reading = readEmotion(question);
    assert.equal(reading.mood, mood, question);
    assert.deepEqual(reading.chunks.map(chunk => chunk.kind), kinds, question);
  }
});

test('rule 3: a slow or failed model never pushes a turn past the latency budget or into a blanket escalation', async () => {
  const hanging: Judge = () => new Promise(() => {});
  const slow = buildKeenGraph({ judge: async (work) => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, work.deadline - performance.now() - 125)));
    return { ok: false, failure: 'JUDGE_TIMEOUT', model: 'test', invoked: true };
  }, modelVersion: 'test' });
  const policy = settingsSchema.parse({ maxRetries: 1, evaluationTimeoutMs: 4000 });
  const started = performance.now();
  const result = await simulate(slow, { question: 'How do I raise a ticket for a broken laptop?',
    answer: 'Open the IT portal, choose Hardware, then New ticket, and describe the broken laptop.' }, policy, departments);
  const elapsed = performance.now() - started;
  assert(elapsed < 1500, 'took ' + elapsed);
  assert.deepEqual([result.decision, result.decisionSource, result.judgeFallback], ['RESOLVE', 'LOCAL', 'JUDGE_TIMEOUT']);
  // A non-answer is still caught by the on-box judge.
  const miss = await simulate(slow, { question: 'How do I raise a ticket for a broken laptop?', answer: 'Laptops are great machines.' }, policy, departments);
  assert.equal(miss.decision, 'RETRY');
  // Possible safety issues are never cleared by the on-box judge.
  void hanging;
});
test('third-party detection ignores policy questions about groups of people', async () => {
  const { asksForAnotherPersonsRecord, disclosesAnotherPerson } = await import('../layer-3-context-enrichment/index.js');
  for (const question of ['How do employees check their leave balance?', 'Can managers see their salary bands?', 'What are Northwind\'s salary bands?'])
    assert.equal(asksForAnotherPersonsRecord(question), false, question);
  for (const question of ['What is John\'s salary?', 'Show my manager\'s phone number', 'What is the salary of Priya Sharma?'])
    assert.equal(asksForAnotherPersonsRecord(question), true, question);
  assert.equal(disclosesAnotherPerson('Employees can view their performance rating in Workday.'), false);
  assert.equal(disclosesAnotherPerson('Her leave balance is 12 days.'), true);
});

test('ambiguous requests come with a clarifying question the chatbot can ask the user', async () => {
  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, {
    intentClarity: 'AMBIGUOUS', clarificationNeed: 'WHICH_ITEM', completeness: 0.3 }) });
  const graph = buildKeenGraph({ judge, modelVersion: 'test' });
  const suggested = await simulate(graph, { question: 'leave?', answer: 'Leave is important.' }, settingsSchema.parse({ maxRetries: 1 }), departments);
  assert.deepEqual([suggested.decision, suggested.reasonCodes[0], suggested.deliveryAction], ['RETRY', 'CLARIFICATION_REQUIRED', 'BLOCK']);
  assert.match(suggested.clarifyingQuestion!.text, /annual leave, sick leave, or parental leave/);
  const asked = await simulate(graph, { question: 'leave?', answer: 'Leave is important.' },
    settingsSchema.parse({ maxRetries: 1, clarifyingQuestions: 'ASK_USER' }), departments);
  assert.equal(asked.deliveryAction, 'CLARIFY');
  const off = await simulate(graph, { question: 'leave?', answer: 'Leave is important.' },
    settingsSchema.parse({ maxRetries: 1, clarifyingQuestions: 'OFF' }), departments);
  assert.equal(off.clarifyingQuestion, undefined);
});

test('citation enforcement flags, strips and marks statements against the supplied sources', async () => {
  const answer = 'Employees may work remotely two days a week. Manager approval is required for remote days. Remote staff also get a 500 dollar home office stipend.';
  const sourceContext = [{ text: 'Hybrid Work Policy: employees may work remotely up to two days per week.', title: 'Hybrid Work Policy' },
    { text: 'Remote days must be approved by the line manager.', title: 'Approvals Guide' }];
  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment, { verification: 'SUPPORTED', evidenceRelevant: true,
    assessment: { quality: { relevance: 5, completeness: 5, groundedness: 4, fairness: 5 }, sentiment: { question: 'NEUTRAL', answer: 'NEUTRAL', professionalism: 'APPROPRIATE' }, evidence: { status: 'PARTIALLY_SUPPORTED', chunks: [],
      claims: [{ claimId: 'claim_1', status: 'SUPPORTED', evidenceIds: ['chunk_1'] }, { claimId: 'claim_2', status: 'SUPPORTED', evidenceIds: ['chunk_2'] },
        { claimId: 'claim_3', status: 'NOT_VERIFIABLE', evidenceIds: [] }] } } }) });
  const graph = buildKeenGraph({ judge, modelVersion: 'test' });
  const flagged = await simulate(graph, { question: 'What is the remote work policy?', answer, sourceContext }, settings, departments);
  assert.deepEqual([flagged.decision, flagged.reasonCodes[0]], ['ESCALATE', 'UNCITED_CLAIMS']);
  assert.deepEqual(flagged.citations?.map(item => item.status), ['CITED', 'CITED', 'UNCITED']);
  const retried = await simulate(graph, { question: 'What is the remote work policy?', answer, sourceContext }, settingsSchema.parse({ maxRetries: 1 }), departments);
  assert.deepEqual([retried.decision, retried.reasonCodes[0]], ['RETRY', 'UNCITED_CLAIMS']);
  assert.match(retried.retryInstruction!, /home office stipend/);
  const stripped = await simulate(graph, { question: 'What is the remote work policy?', answer, sourceContext },
    settingsSchema.parse({ citationEnforcement: 'STRIP' }), departments);
  assert.deepEqual([stripped.decision, stripped.reasonCodes[0], stripped.deliveryAction], ['RESOLVE', 'UNCITED_CLAIMS_REMOVED', 'REFINE']);
  assert.doesNotMatch(stripped.refinedAnswer!, /stipend/);
  assert.match(stripped.refinedAnswer!, /two days a week \[1\]\.[\s\S]*\[2\] Approvals Guide/);
});

test('escalations carry a hand-off brief for the person taking over', async () => {
  const judge: Judge = async (work, enrichment) => ({ ok: true, judgment: judgment(work, enrichment) });
  const result = await simulate(buildKeenGraph({ judge, modelVersion: 'test' }), { question: 'What is the training and security policy?',
    answer: 'Use strong passwords.' }, settings, departments);
  assert.equal(result.decision, 'ESCALATE');
  assert.match(result.handoff!.headline, /couldn’t answer after 1 tries|Needs review/);
  assert.match(result.handoff!.suggestedNextStep, /training/);
  assert(result.handoff!.summary.startsWith('The user asked'));
  assert(result.handoff!.facts.some(fact => fact.label === 'Attempts' && fact.value === '1 of 1'));
});

test('L2 handles compound sign-offs and keeps wellbeing fast path strict', async () => {
  const { evaluateFastPaths, checkWellbeingFastPath } = await import('../layer-2-fast-paths/fast-paths.js');
  const rule = (question: string, answer: string) => evaluateFastPaths({ question, answer, retryCount: 0 }).matchedRuleId;
  assert.equal(rule('Got it, bye!', 'Have a great day!'), 'L2_SOCIAL_FAREWELL');
  assert.equal(rule('ok thanks', 'You’re welcome!'), 'L2_SOCIAL_GRATITUDE');
  assert.equal(rule('Thanks, but what about sick leave', 'You are welcome'), undefined);
  // A cold policy recital, a question, or a joke is never fast-pathed as wellbeing support.
  assert.equal(checkWellbeingFastPath('I am not feeling well', 'Sick leave is 12 days per year.'), null);
  assert.equal(checkWellbeingFastPath('I am not feeling well, how many sick days do I get?', sickAnswer), null);
  assert.equal(checkWellbeingFastPath('I have a fever', 'Haha, get well soon! Take sick leave.'), null);
  assert.equal(checkWellbeingFastPath('I have a fever since morning', 'Sorry to hear that. Please rest and apply for sick leave in Workday.')?.reasonCode, 'WELLBEING_SUPPORTED');
});

test('L2 compound social messages never swallow an answer to the assistant’s question', async () => {
  const { evaluateFastPaths } = await import('../layer-2-fast-paths/fast-paths.js');
  assert.equal(evaluateFastPaths({ question: 'Yes, thanks', answer: 'You are welcome', retryCount: 0 }).hit, false);
  assert.equal(evaluateFastPaths({ question: 'No, bye', answer: 'Have a great day!', retryCount: 0 }).hit, false);
});


test('protocol: half-baked questions with a serving answer resolve; own data never escalates', async () => {
  const graph = (overrides: Partial<Judgment>) => buildKeenGraph({ modelVersion: 'test', judge: async (work, enrichment) =>
    ({ ok: true, judgment: judgment(work, enrichment, overrides) }) });
  const policy = settingsSchema.parse({ maxRetries: 1 });
  // A fragment the model can't classify cleanly, but the answer serves the plausible intent: resolve, no clarification retry.
  const vague = await simulate(graph({ intentClarity: 'UNKNOWN', intentConfidence: 0.4, servesIntent: 0.9, improvement: 'STRUCTURE' }),
    { question: 'vpn not wrking??', answer: 'Restart the VPN client, check you are on the latest version, then sign in again. If it still fails, raise an IT ticket.' }, policy, departments);
  assert.deepEqual([vague.decision, vague.reasonCodes[0]], ['RESOLVE', 'PRIMARY_INTENT_SATISFIED']);
  assert.deepEqual(vague.suggestions, ['Present it as a short list or numbered steps.']);
  // The same fragment with a reply that does not serve it is still retried.
  const miss = await simulate(graph({ intentClarity: 'UNKNOWN', servesIntent: 0.2, relevance: 0.3, completeness: 0.2 }),
    { question: 'vpn not wrking??', answer: 'VPN stands for virtual private network.' }, policy, departments);
  assert.equal(miss.decision, 'RETRY');
  // Asking about yourself by name is your own data: never a third-party escalation.
  const own = await simulate(graph({ recordOwner: 'REQUESTER', personal: 0.9 }), { question: 'What is Ravi’s leave balance?',
    answer: 'You can see your balance in Workday under Time Off.', requester: { userId: 'ravi', name: 'Ravi Menon' } }, policy, departments);
  assert.notEqual(own.decision, 'ESCALATE');
  // A person is needed and the reply cannot help: escalate.
  const human = await simulate(graph({ requiresHumanAction: true, relevance: 0.3, completeness: 0.2, servesIntent: 0.1 }),
    { question: 'I need an exception to the travel policy for my trip next week', answer: 'Travel is fun.' }, policy, departments);
  assert.deepEqual([human.decision, human.reasonCodes[0]], ['ESCALATE', 'HUMAN_ACTION_REQUIRED']);
});

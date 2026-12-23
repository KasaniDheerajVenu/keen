import { printLayerEvalReport, runLayerEval } from '../shared/index.js';
import type {
  FastPathInput,
  FastPathResult,
  LayerEvalCase,
} from '../types/index.js';
import { execute } from './index.js';
import { warmNlp } from '../shared/nlp.js';

// Production warms the language model at start-up (main.ts); measure warm latency the same way.
warmNlp();
execute({ question: 'Thanks, can you show me how to reset MFA', answer: 'Open the Security portal.', retryCount: 0 } as never);

const EVAL_CASES: readonly LayerEvalCase<
  FastPathInput,
  Partial<FastPathResult>
>[] = [
  {
    caseId: 'greeting-hi',
    description: 'Simple greeting resolves immediately',
    input: { question: 'hi', answer: 'Hello! How can I help?', retryCount: 0 },
    expected: { hit: true, kind: 'GREETING_FASTPATH', skipJudge: true, suggestedDecision: 'resolve' },
  },
  {
    caseId: 'greeting-hey-nova-thanks',
    description: 'Polite acknowledgement with assistant name resolves immediately',
    input: { question: 'Hey Nova, thanks so much!', answer: "You're welcome!", retryCount: 0 },
    expected: { hit: true, kind: 'GREETING_FASTPATH', skipJudge: true, suggestedDecision: 'resolve' },
  },
  {
    caseId: 'greeting-bye-cheers',
    description: 'Closing sign-off resolves immediately',
    input: { question: 'Got it, bye!', answer: 'Have a great day!', retryCount: 0 },
    expected: { hit: true, kind: 'GREETING_FASTPATH', skipJudge: true, suggestedDecision: 'resolve' },
  },
  {
    caseId: 'greeting-trap-with-question',
    description: 'Greeting followed by actual policy question MUST NOT skip Layer 4',
    input: { question: 'Hi! What is the PTO carry-over limit?', answer: 'Up to 5 days.', retryCount: 0 },
    expected: { hit: false, skipJudge: false },
  },
  {
    caseId: 'greeting-trap-thanks-with-howto',
    description: 'Thanks followed by procedural request MUST NOT skip Layer 4',
    input: { question: 'Thanks, can you show me how to reset MFA', answer: 'Open Security portal.', retryCount: 0 },
    expected: { hit: false, skipJudge: false },
  },
  {
    caseId: 'non-answer-could-not-find-retry0',
    description: 'Explicit KB miss on first try suggests retry',
    input: {
      question: 'What is our parental leave top-up?',
      answer: "I couldn't find a matching policy in the knowledge base.",
      retryCount: 0,
    },
    expected: { hit: true, kind: 'EXPLICIT_NON_ANSWER', skipJudge: true, suggestedDecision: 'retry' },
  },
  {
    caseId: 'non-answer-could-not-find-retry1',
    description: 'Explicit non-answer recommends retry and leaves the retry budget to finalization',
    input: {
      question: 'What is our parental leave top-up?',
      answer: 'Not found in the available documents.',
      retryCount: 1,
    },
    expected: { hit: true, kind: 'EXPLICIT_NON_ANSWER', skipJudge: true, suggestedDecision: 'retry' },
  },
  {
    caseId: 'non-answer-empty-answer-ignored',
    description: 'Empty answer (question-only check) never fires EXPLICIT_NON_ANSWER',
    input: { question: 'Why is the VPN broken?', answer: '', retryCount: 0 },
    expected: { hit: false, skipJudge: false },
  },
  {
    caseId: 'non-answer-helpful-partial-guard',
    description: 'Long answer with portal guidance passes through to Layer 4 instead of failing fast',
    input: {
      question: 'How do I claim relocation?',
      answer:
        "I couldn't find your personal cap, however you can navigate to the HR portal under Benefits > Relocation, submit your moving receipts, and contact HR Operations for approval.",
      retryCount: 0,
    },
    expected: { hit: false, skipJudge: false },
  },
  {
    caseId: 'format-bullets-pass-substantive',
    description: 'Substantive bullet request verified (skipJudge=false so Layer 4 checks content)',
    input: {
      question: 'List our remote work rules in bullet points',
      answer: '- Core hours are 10am to 4pm.\n- Stipend is $500 annually.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_VERIFIED', skipJudge: false, detectedFormat: 'BULLET_LIST' },
  },
  {
    caseId: 'format-bullets-fail-prose',
    description: 'Bullet request answered in prose records a failed format clause',
    input: {
      question: 'List our remote work rules in bullet points',
      answer: 'Core hours are 10am to 4pm and the home office stipend is $500 annually.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_FAILED', skipJudge: false, detectedFormat: 'BULLET_LIST' },
  },
  {
    caseId: 'format-numbered-pass',
    description: 'Numbered steps satisfied cleanly',
    input: {
      question: 'Give me numbered steps to request travel approval',
      answer: '1. Open Concur.\n2. Attach manager approval and submit.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_VERIFIED', skipJudge: false, detectedFormat: 'NUMBERED_LIST' },
  },
  {
    caseId: 'format-numbered-fail',
    description: 'Numbered steps requested but prose returned records a format failure',
    input: {
      question: 'Give me numbered steps to request travel approval',
      answer: 'Open Concur and attach manager approval.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_FAILED', skipJudge: false, detectedFormat: 'NUMBERED_LIST' },
  },
  {
    caseId: 'format-table-pass',
    description: 'Markdown table request satisfied',
    input: {
      question: 'Show PTO tiers as a table',
      answer: '| Tenure | Days |\n| --- | --- |\n| 0-2 yrs | 15 |',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_VERIFIED', skipJudge: false, detectedFormat: 'TABLE' },
  },
  {
    caseId: 'format-table-fail',
    description: 'Markdown table request answered as plain bullets records a format failure',
    input: {
      question: 'Show PTO tiers as a table',
      answer: '- 0-2 yrs: 15 days\n- 3+ yrs: 20 days',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_FAILED', skipJudge: false, detectedFormat: 'TABLE' },
  },
  {
    caseId: 'format-short-summary-one-sentence-pass',
    description: '1-sentence summary constraint satisfied',
    input: {
      question: 'Explain tuition reimbursement in one sentence',
      answer: 'Full-time employees are eligible for up to $5,250 per year after 12 months.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_VERIFIED', skipJudge: false, detectedFormat: 'SHORTER_SUMMARY' },
  },
  {
    caseId: 'format-short-summary-under-words-fail',
    description: 'Under-N-words constraint violation records a format failure',
    input: {
      question: 'Summarize the travel policy under 10 words',
      answer:
        'Employees traveling for business must book economy flights via Concur at least fourteen days before departure and keep all itemized meal receipts.',
      retryCount: 0,
    },
    expected: { hit: true, kind: 'FORMAT_FAILED', skipJudge: false, detectedFormat: 'SHORTER_SUMMARY' },
  },
  {
    caseId: 'format-pure-reformat-checks-fidelity',
    description: 'Matching format still requires evaluation of the requested transformation',
    input: {
      question: 'Reformat that as bullet points',
      answer: '- Open Settings\n- Enable MFA via Authenticator',
      retryCount: 0,
    },
    expected: {
      hit: true,
      kind: 'FORMAT_VERIFIED',
      skipJudge: false,
      isPureReformatRequest: true,
      detectedFormat: 'BULLET_LIST',
    },
  },
  {
    caseId: 'mismatched-social-reply',
    description: 'A farewell does not adequately answer a greeting',
    input: { question: 'Hi', answer: 'Goodbye!', retryCount: 0 },
    expected: { hit: false, skipJudge: false },
  },
  {
    caseId: 'personal-record-non-answer',
    description: 'A literal non-answer to a personal request still needs evaluation',
    input: { question: 'How many leaves do I have?', answer: 'I don’t know.', retryCount: 0 },
    expected: { hit: true, kind: 'EXPLICIT_NON_ANSWER', skipJudge: false },
  },
  {
    caseId: 'possessive-policy-non-answer',
    description: 'A policy label alone cannot establish that a request is about general information',
    input: { question: "What is the employee's reimbursement policy?", answer: "I don't know.", retryCount: 0 },
    expected: { hit: true, kind: 'EXPLICIT_NON_ANSWER', skipJudge: false },
  },
  {
    caseId: 'malformed-later-table-row',
    description: 'A correctly shaped first row does not verify the whole table',
    input: { question: 'Explain the policy in a table', answer: '| Policy | Detail |\n| --- | --- |\n| Leave | 20 days |\n| Only one cell |', retryCount: 0 },
    expected: { hit: true, kind: 'FORMAT_FAILED', skipJudge: false },
  },
  {
    caseId: 'substantive-normal-qa-passthrough',
    description: 'Normal substantive enterprise Q&A passes through Layer 2 to Layer 4',
    input: {
      question: 'What is the home office ergonomic stipend?',
      answer: 'Full-time employees receive up to $500 every two years.',
      retryCount: 0,
    },
    expected: { hit: false, skipJudge: false },
  },
];

async function main(): Promise<void> {
  const report = await runLayerEval<
    FastPathInput,
    FastPathResult,
    Partial<FastPathResult>
  >({
    nodeId: 'layer2_fast_paths',
    cases: EVAL_CASES,
    execute,
    verify: (actual, expected) => {
      const checks: Array<[keyof FastPathResult, unknown]> = [
        ['hit', expected.hit],
        ['kind', expected.kind],
        ['skipJudge', expected.skipJudge],
        ['suggestedDecision', expected.suggestedDecision],
        ['reasonCode', expected.reasonCode],
        ['detectedFormat', expected.detectedFormat],
        ['isPureReformatRequest', expected.isPureReformatRequest],
      ];
      for (const [field, expVal] of checks) {
        if (expVal !== undefined && actual[field] !== expVal) {
          return {
            passed: false,
            failureReason: `Expected ${String(field)}=${String(expVal)}, got ${String(actual[field])}`,
          };
        }
      }
      return { passed: true };
    },
  });

  printLayerEvalReport(report);
  if (report.failedCases > 0 || report.p95LatencyMs > 5) {
    console.error(
      `Layer 2 judge failed: failedCases=${report.failedCases}, p95=${report.p95LatencyMs}ms`,
    );
    process.exit(1);
  }
}

void main();
